use std::fs::{File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::error::AppError;

const STREAM_IO_BUF_CAPACITY: usize = 256 * 1024;

fn reject_if_symlink(path: &Path, action: &str) -> Result<(), AppError> {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(AppError::InvalidInput(format!(
                "Refusing to {} symlink '{}'",
                action,
                path.display()
            )));
        }
    }
    Ok(())
}

fn apply_no_follow(opts: &mut OpenOptions) {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0x0100); // O_NOFOLLOW
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0o400000); // O_NOFOLLOW
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = opts;
    }
}

/// Opens an existing file path for reading after rejecting symlinks (`O_NOFOLLOW` on Unix).
pub fn open_safe_read_path(path: &Path) -> Result<File, AppError> {
    reject_if_symlink(path, "read")?;
    let mut opts = OpenOptions::new();
    opts.read(true);
    apply_no_follow(&mut opts);
    opts.open(path)
        .map_err(|e| AppError::Other(format!("Failed to open file '{}': {}", path.display(), e)))
}

/// Opens an existing file for reading after rejecting symlinks (`O_NOFOLLOW` on Unix).
pub fn open_safe_read_file(file_path: &str) -> Result<File, AppError> {
    open_safe_read_path(Path::new(file_path))
}

/// Creates or truncates a file for writing after rejecting symlinks (`O_NOFOLLOW` on Unix).
pub fn create_safe_write_file(file_path: &str) -> Result<File, AppError> {
    let path = Path::new(file_path);
    reject_if_symlink(path, "write to")?;
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    apply_no_follow(&mut opts);
    opts.open(path)
        .map_err(|e| AppError::Other(format!("Failed to create file '{}': {}", file_path, e)))
}

fn make_atomic_temp_path(target_path: &Path) -> PathBuf {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let short = &id[..12];
    let file_name = target_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "export".to_string());
    let temp_name = format!(".{}.datacore.tmp.{}", file_name, short);
    match target_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(temp_name),
        _ => PathBuf::from(temp_name),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompressionFormat {
    None,
    Gzip,
    Zstd,
}

/// Detects compression format from the file extension (case-insensitive).
pub fn detect_compression(file_path: &str) -> CompressionFormat {
    let lower = file_path.to_lowercase();
    if lower.ends_with(".gz") || lower.ends_with(".gzip") {
        CompressionFormat::Gzip
    } else if lower.ends_with(".zst") || lower.ends_with(".zstd") {
        CompressionFormat::Zstd
    } else {
        CompressionFormat::None
    }
}

/// Strips a trailing compression extension (`.gz`, `.gzip`, `.zst`, `.zstd`) if present.
pub fn strip_compression_ext(file_path: &str) -> &str {
    let lower = file_path.to_lowercase();
    for ext in [".gzip", ".zstd", ".gz", ".zst"] {
        if lower.ends_with(ext) {
            return &file_path[..file_path.len() - ext.len()];
        }
    }
    file_path
}

struct AtomicCountingWriter<W: Write> {
    inner: W,
    bytes: Arc<AtomicU64>,
}

impl<W: Write> Write for AtomicCountingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.bytes.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// Asynchronous streaming file writer that offloads gzip/zstd compression and
/// disk I/O to a dedicated `tokio::task::spawn_blocking` thread via an `mpsc` channel
/// so the Tokio async runtime is never blocked. Writes atomically via a sibling temp file
/// and renames into place only on `finish()` so failed/aborted exports never clobber existing files.
pub struct AsyncCompressedFileWriter {
    tx: Option<mpsc::Sender<Vec<u8>>>,
    handle: Option<JoinHandle<Result<u64, AppError>>>,
    bytes_written: Arc<AtomicU64>,
    target_path: PathBuf,
    temp_path: PathBuf,
    finished: bool,
}

impl AsyncCompressedFileWriter {
    pub fn create(file_path: &str, compression: CompressionFormat) -> Result<Self, AppError> {
        let target_path = PathBuf::from(file_path);
        reject_if_symlink(&target_path, "write to")?;
        let temp_path = make_atomic_temp_path(&target_path);

        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        apply_no_follow(&mut opts);
        let file = opts.open(&temp_path).map_err(|e| {
            AppError::Other(format!(
                "Failed to create export temp file '{}': {}",
                temp_path.display(),
                e
            ))
        })?;
        let bytes_written = Arc::new(AtomicU64::new(0));
        let bytes_clone = bytes_written.clone();

        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(8);

        let handle = tokio::task::spawn_blocking(move || -> Result<u64, AppError> {
            let counting = AtomicCountingWriter {
                inner: BufWriter::with_capacity(STREAM_IO_BUF_CAPACITY, file),
                bytes: bytes_clone.clone(),
            };

            match compression {
                CompressionFormat::None => {
                    let mut writer = counting;
                    while let Some(chunk) = rx.blocking_recv() {
                        writer
                            .write_all(&chunk)
                            .map_err(|e| AppError::Other(format!("File write error: {}", e)))?;
                    }
                    writer
                        .flush()
                        .map_err(|e| AppError::Other(format!("File flush error: {}", e)))?;
                }
                CompressionFormat::Gzip => {
                    let mut encoder = GzEncoder::new(counting, Compression::default());
                    while let Some(chunk) = rx.blocking_recv() {
                        encoder
                            .write_all(&chunk)
                            .map_err(|e| AppError::Other(format!("Gzip write error: {}", e)))?;
                    }
                    let mut inner = encoder
                        .finish()
                        .map_err(|e| AppError::Other(format!("Gzip finish error: {}", e)))?;
                    inner
                        .flush()
                        .map_err(|e| AppError::Other(format!("Gzip flush error: {}", e)))?;
                }
                CompressionFormat::Zstd => {
                    let mut encoder = zstd::stream::write::Encoder::new(counting, 3)
                        .map_err(|e| AppError::Other(format!("Zstd init error: {}", e)))?;
                    while let Some(chunk) = rx.blocking_recv() {
                        encoder
                            .write_all(&chunk)
                            .map_err(|e| AppError::Other(format!("Zstd write error: {}", e)))?;
                    }
                    let mut inner = encoder
                        .finish()
                        .map_err(|e| AppError::Other(format!("Zstd finish error: {}", e)))?;
                    inner
                        .flush()
                        .map_err(|e| AppError::Other(format!("Zstd flush error: {}", e)))?;
                }
            }

            Ok(bytes_clone.load(Ordering::Relaxed))
        });

        Ok(Self {
            tx: Some(tx),
            handle: Some(handle),
            bytes_written,
            target_path,
            temp_path,
            finished: false,
        })
    }

    pub fn bytes_written_so_far(&self) -> u64 {
        self.bytes_written.load(Ordering::Relaxed)
    }

    pub async fn write_all(&mut self, data: &[u8]) -> Result<(), AppError> {
        if data.is_empty() {
            return Ok(());
        }
        let tx = self
            .tx
            .as_ref()
            .ok_or_else(|| AppError::Other("Writer already closed".to_string()))?;
        tx.send(data.to_vec()).await.map_err(|_| {
            AppError::Other("Compression writer task terminated unexpectedly".to_string())
        })
    }

    pub async fn finish(mut self) -> Result<u64, AppError> {
        drop(self.tx.take());
        let total_bytes = if let Some(handle) = self.handle.take() {
            match handle.await {
                Ok(Ok(b)) => b,
                Ok(Err(e)) => {
                    let _ = std::fs::remove_file(&self.temp_path);
                    self.finished = true;
                    return Err(e);
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&self.temp_path);
                    self.finished = true;
                    return Err(AppError::Other(format!(
                        "Compression task join error: {}",
                        e
                    )));
                }
            }
        } else {
            self.bytes_written.load(Ordering::Relaxed)
        };

        if let Err(e) = reject_if_symlink(&self.target_path, "write to") {
            let _ = std::fs::remove_file(&self.temp_path);
            self.finished = true;
            return Err(e);
        }

        std::fs::rename(&self.temp_path, &self.target_path).map_err(|e| {
            let _ = std::fs::remove_file(&self.temp_path);
            self.finished = true;
            AppError::Other(format!(
                "Failed to finalize export file '{}': {}",
                self.target_path.display(),
                e
            ))
        })?;
        self.finished = true;
        Ok(total_bytes)
    }

    pub async fn abort(mut self) {
        drop(self.tx.take());
        if let Some(handle) = self.handle.take() {
            let _ = handle.await;
        }
        let _ = std::fs::remove_file(&self.temp_path);
        self.finished = true;
    }
}

impl Drop for AsyncCompressedFileWriter {
    fn drop(&mut self) {
        if !self.finished {
            let _ = std::fs::remove_file(&self.temp_path);
        }
    }
}

/// Reader wrapper that atomically tracks raw bytes read from the underlying file
/// (before decompression) for O(1) single-pass byte-based import progress (`P-03`).
pub struct CountingReader<R: Read> {
    inner: R,
    bytes_read: Arc<AtomicU64>,
}

impl<R: Read> CountingReader<R> {
    pub fn new(inner: R, bytes_read: Arc<AtomicU64>) -> Self {
        Self { inner, bytes_read }
    }
}

impl<R: Read> Read for CountingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.bytes_read.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// Default hard ceiling on total decompressed bytes (16 GiB) to mitigate zip-bomb DoS.
pub const DEFAULT_MAX_DECOMPRESSED_BYTES: u64 = 16 * 1024 * 1024 * 1024;
/// Default maximum decompression expansion ratio (100:1) enforced after the grace floor.
pub const DEFAULT_MAX_DECOMPRESSION_RATIO: u64 = 100;
/// Grace floor (4 MiB) below which expansion ratio is not enforced so small legitimate
/// repetitive files do not trigger false positives.
pub const DEFAULT_DECOMPRESSION_RATIO_GRACE_BYTES: u64 = 4 * 1024 * 1024;

/// Streaming reader wrapper that enforces both a hard decompressed byte ceiling and
/// a maximum expansion ratio (`decompressed / compressed`) to mitigate zip-bomb DoS.
pub struct BoundedDecompressReader<R: Read> {
    inner: R,
    compressed_bytes_read: Arc<AtomicU64>,
    decompressed_bytes: u64,
    max_decompressed_bytes: u64,
    max_ratio: u64,
    ratio_grace_bytes: u64,
}

impl<R: Read> BoundedDecompressReader<R> {
    pub fn new(
        inner: R,
        compressed_bytes_read: Arc<AtomicU64>,
        max_decompressed_bytes: u64,
        max_ratio: u64,
        ratio_grace_bytes: u64,
    ) -> Self {
        Self {
            inner,
            compressed_bytes_read,
            decompressed_bytes: 0,
            max_decompressed_bytes,
            max_ratio,
            ratio_grace_bytes,
        }
    }

    pub fn with_defaults(inner: R, compressed_bytes_read: Arc<AtomicU64>) -> Self {
        Self::new(
            inner,
            compressed_bytes_read,
            DEFAULT_MAX_DECOMPRESSED_BYTES,
            DEFAULT_MAX_DECOMPRESSION_RATIO,
            DEFAULT_DECOMPRESSION_RATIO_GRACE_BYTES,
        )
    }
}

impl<R: Read> Read for BoundedDecompressReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.decompressed_bytes > self.max_decompressed_bytes {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!(
                    "Decompression aborted: output exceeded maximum allowed size ({} bytes); possible zip-bomb",
                    self.max_decompressed_bytes
                ),
            ));
        }

        let remaining_plus_one = self
            .max_decompressed_bytes
            .saturating_sub(self.decompressed_bytes)
            .saturating_add(1);
        let to_read = (buf.len() as u64).min(remaining_plus_one) as usize;
        let n = self.inner.read(&mut buf[..to_read])?;
        if n == 0 {
            return Ok(0);
        }
        self.decompressed_bytes = self.decompressed_bytes.saturating_add(n as u64);

        if self.decompressed_bytes > self.max_decompressed_bytes {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!(
                    "Decompression aborted: output exceeded maximum allowed size ({} bytes); possible zip-bomb",
                    self.max_decompressed_bytes
                ),
            ));
        }

        if self.max_ratio > 0 && self.decompressed_bytes > self.ratio_grace_bytes {
            let compressed = self.compressed_bytes_read.load(Ordering::Relaxed).max(1);
            let max_allowed = compressed.saturating_mul(self.max_ratio);
            if self.decompressed_bytes > max_allowed {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "Decompression aborted: expansion ratio exceeded {}:1 ({} decompressed bytes from {} compressed bytes); possible zip-bomb",
                        self.max_ratio, self.decompressed_bytes, compressed
                    ),
                ));
            }
        }

        Ok(n)
    }
}

/// Opens a file, wraps the raw file handle in a `CountingReader` for byte-based progress,
/// and applies the appropriate streaming decompressor based on extension.
/// Intended to be used inside `tokio::task::spawn_blocking` so decompression never blocks Tokio.
pub fn open_decompressed_reader_with_counter(
    file_path: &str,
    bytes_read: Arc<AtomicU64>,
) -> Result<Box<dyn Read + Send>, AppError> {
    let file = open_safe_read_file(file_path)?;
    let compressed_counter = Arc::clone(&bytes_read);
    let counting = CountingReader::new(file, bytes_read);
    let buf_reader = BufReader::with_capacity(STREAM_IO_BUF_CAPACITY, counting);

    match detect_compression(file_path) {
        CompressionFormat::None => Ok(Box::new(buf_reader)),
        CompressionFormat::Gzip => Ok(Box::new(BoundedDecompressReader::with_defaults(
            GzDecoder::new(buf_reader),
            compressed_counter,
        ))),
        CompressionFormat::Zstd => {
            let decoder = zstd::stream::read::Decoder::new(buf_reader)
                .map_err(|e| AppError::Other(format!("Zstd decoder init error: {}", e)))?;
            Ok(Box::new(BoundedDecompressReader::with_defaults(
                decoder,
                compressed_counter,
            )))
        }
    }
}

/// Opens a file and wraps it with the appropriate streaming decompressor based on extension.
/// Intended to be used inside `tokio::task::spawn_blocking` so decompression never blocks Tokio.
pub fn open_decompressed_reader(file_path: &str) -> Result<Box<dyn Read + Send>, AppError> {
    open_decompressed_reader_with_counter(file_path, Arc::new(AtomicU64::new(0)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_bounded_decompress_reader_enforces_max_bytes_and_ratio() {
        // 1. Hard decompressed byte cap with custom small limit
        let compressed_counter = Arc::new(AtomicU64::new(500));
        let mut bounded = BoundedDecompressReader::new(
            std::io::repeat(b'A'),
            compressed_counter,
            1024,
            100,
            1024 * 1024,
        );
        let mut sink = Vec::new();
        let err = bounded
            .read_to_end(&mut sink)
            .expect_err("must reject stream exceeding max_decompressed_bytes");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        assert!(err.to_string().contains("maximum allowed size"));
        assert!(sink.len() <= 1024);

        // 2. Small repetitive payload under grace floor succeeds without false positive
        let small_dir = tempdir().expect("tempdir");
        let small_gz = small_dir.path().join("small_repetitive.csv.gz");
        {
            let f = File::create(&small_gz).unwrap();
            let mut enc = GzEncoder::new(f, Compression::best());
            enc.write_all(&vec![b'0'; 256 * 1024]).unwrap();
            enc.finish().unwrap();
        }
        let mut reader = open_decompressed_reader(small_gz.to_str().unwrap()).unwrap();
        let mut out = Vec::new();
        reader
            .read_to_end(&mut out)
            .expect("small repetitive payload under 4 MiB grace floor must succeed");
        assert_eq!(out.len(), 256 * 1024);
    }

    #[test]
    fn test_open_decompressed_reader_rejects_gzip_and_zstd_zip_bombs() {
        let dir = tempdir().expect("tempdir");
        // 6 MiB of zeros compresses to ~6 KB in gzip and ~300 B in zstd (>100:1 ratio, >4 MiB grace)
        let payload = vec![0u8; 6 * 1024 * 1024];

        let gz_path = dir.path().join("bomb.csv.gz");
        {
            let f = File::create(&gz_path).unwrap();
            let mut enc = GzEncoder::new(f, Compression::best());
            enc.write_all(&payload).unwrap();
            enc.finish().unwrap();
        }
        let mut gz_reader = open_decompressed_reader(gz_path.to_str().unwrap()).unwrap();
        let mut buf = [0u8; 64 * 1024];
        let mut gz_err = None;
        loop {
            match gz_reader.read(&mut buf) {
                Ok(0) => break,
                Ok(_) => continue,
                Err(e) => {
                    gz_err = Some(e);
                    break;
                }
            }
        }
        let gz_err = gz_err.expect("gzip zip-bomb must be rejected");
        assert_eq!(gz_err.kind(), std::io::ErrorKind::InvalidData);
        assert!(gz_err.to_string().contains("expansion ratio exceeded"));

        let zst_path = dir.path().join("bomb.csv.zst");
        {
            let f = File::create(&zst_path).unwrap();
            let mut enc = zstd::stream::write::Encoder::new(f, 3).unwrap();
            enc.write_all(&payload).unwrap();
            enc.finish().unwrap();
        }
        let mut zst_reader = open_decompressed_reader(zst_path.to_str().unwrap()).unwrap();
        let mut zst_err = None;
        loop {
            match zst_reader.read(&mut buf) {
                Ok(0) => break,
                Ok(_) => continue,
                Err(e) => {
                    zst_err = Some(e);
                    break;
                }
            }
        }
        let zst_err = zst_err.expect("zstd zip-bomb must be rejected");
        assert_eq!(zst_err.kind(), std::io::ErrorKind::InvalidData);
        assert!(zst_err.to_string().contains("expansion ratio exceeded"));
    }

    #[tokio::test]
    async fn test_async_writer_atomic_preserves_existing_file_on_abort() {
        let dir = tempdir().expect("tempdir");
        let target = dir.path().join("backup.csv");
        std::fs::write(&target, b"original-data").unwrap();

        let mut writer =
            AsyncCompressedFileWriter::create(target.to_str().unwrap(), CompressionFormat::None)
                .unwrap();
        writer.write_all(b"partial-new-data").await.unwrap();
        writer.abort().await;

        assert_eq!(std::fs::read(&target).unwrap(), b"original-data");
        let leftover_temps: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".datacore.tmp."))
            .collect();
        assert!(leftover_temps.is_empty(), "temp file must be cleaned up");
    }

    #[cfg(unix)]
    #[test]
    fn test_async_writer_and_reader_reject_symlinks() {
        let dir = tempdir().expect("tempdir");
        let real_file = dir.path().join("real.csv");
        std::fs::write(&real_file, b"id\n1\n").unwrap();

        let link_path = dir.path().join("link.csv");
        std::os::unix::fs::symlink(&real_file, &link_path).unwrap();

        let read_err = open_decompressed_reader(link_path.to_str().unwrap())
            .err()
            .expect("must reject reading symlink");
        assert!(matches!(read_err, AppError::InvalidInput(_)));

        let write_err =
            AsyncCompressedFileWriter::create(link_path.to_str().unwrap(), CompressionFormat::None)
                .err()
                .expect("must reject writing to symlink");
        assert!(matches!(write_err, AppError::InvalidInput(_)));
    }
}

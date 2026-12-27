use crate::commands::transfer_commands::preview_import_file;
use crate::services::path_guard::validate_safe_transfer_path;
use tempfile::tempdir;

#[tokio::test]
async fn test_preview_import_file_blocks_directory_traversal() {
    let res = preview_import_file("../../../etc/passwd".to_string(), None).await;
    assert!(res.is_err());
    let err = res.err().unwrap();
    assert!(
        err.contains("Directory traversal") || err.contains("dangerous system location"),
        "Unexpected error: {}",
        err
    );
}

#[tokio::test]
async fn test_preview_import_file_blocks_dangerous_system_path() {
    let res = preview_import_file("/etc/hosts.csv".to_string(), None).await;
    assert!(res.is_err());
    let err = res.err().unwrap();
    assert!(
        err.contains("dangerous system location"),
        "Unexpected error: {}",
        err
    );
}

#[tokio::test]
async fn test_preview_import_file_blocks_invalid_extension() {
    let res = preview_import_file("/tmp/payload.sh".to_string(), None).await;
    assert!(res.is_err());
    let err = res.err().unwrap();
    assert!(err.contains("not allowed"), "Unexpected error: {}", err);
}

#[tokio::test]
async fn test_preview_import_file_blocks_sensitive_user_dir() {
    let res = preview_import_file("~/.ssh/id_rsa.csv".to_string(), None).await;
    assert!(res.is_err());
    let err = res.err().unwrap();
    assert!(
        err.contains("sensitive") || err.contains("denied"),
        "Unexpected error: {}",
        err
    );
}

#[test]
fn test_validate_safe_transfer_path_valid_paths() {
    let dir = tempdir().unwrap();
    let csv_path = dir.path().join("users.csv");
    let json_path = dir.path().join("orders.json");

    let validated_csv = validate_safe_transfer_path(
        csv_path.to_str().unwrap(),
        &["csv", "tsv", "json", "sql", "txt"],
    );
    assert!(validated_csv.is_ok());

    let validated_json = validate_safe_transfer_path(
        json_path.to_str().unwrap(),
        &["csv", "tsv", "json", "sql", "txt"],
    );
    assert!(validated_json.is_ok());
}

#[test]
fn test_validate_safe_transfer_path_directory_traversal_attempts() {
    let attempts = [
        "../../../etc/passwd",
        "../../../../../../etc/shadow.csv",
        "/tmp/../etc/hosts.sql",
        "nested/../../secret.json",
        "%2e%2e/evil.txt",
    ];

    for attempt in attempts {
        let res = validate_safe_transfer_path(attempt, &["csv", "tsv", "json", "sql", "txt"]);
        assert!(res.is_err(), "Path '{}' should have been blocked", attempt);
    }
}

#[test]
fn test_validate_safe_transfer_path_blocked_system_locations() {
    let blocked = [
        "/etc/passwd.csv",
        "/private/etc/sudoers.txt",
        "/System/Library/test.sql",
        "/usr/local/bin/malicious.csv",
        "/bin/bash.json",
        "/sbin/route.txt",
        "/dev/random.sql",
        "/proc/version.txt",
        "/sys/devices/test.csv",
    ];

    for path in blocked {
        let res = validate_safe_transfer_path(path, &["csv", "tsv", "json", "sql", "txt"]);
        assert!(
            res.is_err(),
            "System path '{}' should have been blocked",
            path
        );
        let err = res.err().unwrap();
        assert!(
            err.contains("dangerous system location"),
            "Error for '{}' was: {}",
            path,
            err
        );
    }
}

#[test]
fn test_validate_safe_transfer_path_sensitive_user_locations() {
    let sensitive = [
        "~/.ssh/id_ed25519.csv",
        "~/.gnupg/trustdb.gpg.json",
        "~/.datacore/vault.enc",
        "~/.datacore-community/vault.enc",
        "~/.datacore/.vault.key",
        "~/.datacore-community/.vault.key",
    ];

    for path in sensitive {
        let res =
            validate_safe_transfer_path(path, &["csv", "tsv", "json", "sql", "txt", "enc", "key"]);
        assert!(
            res.is_err(),
            "Sensitive path '{}' should have been blocked",
            path
        );
        let err = res.err().unwrap();
        assert!(
            err.contains("sensitive") || err.contains("denied"),
            "Error for '{}' was: {}",
            path,
            err
        );
    }
}

#[test]
fn test_validate_safe_transfer_path_invalid_extensions() {
    let dir = tempdir().unwrap();
    let bin_path = dir.path().join("exploit.bin");
    let php_path = dir.path().join("webshell.php");
    let no_ext_path = dir.path().join("no_extension");

    let allowed = &["csv", "tsv", "json", "sql", "txt"];

    assert!(validate_safe_transfer_path(bin_path.to_str().unwrap(), allowed).is_err());
    assert!(validate_safe_transfer_path(php_path.to_str().unwrap(), allowed).is_err());
    assert!(validate_safe_transfer_path(no_ext_path.to_str().unwrap(), allowed).is_err());
}

#[tokio::test]
async fn test_save_text_file_success() {
    let dir = tempdir().unwrap();
    let file_path = dir.path().join("test_diagram.svg");
    let content = "<svg><rect width=\"100\" height=\"100\" /></svg>";

    let res = crate::commands::transfer_commands::save_text_file(
        file_path.to_str().unwrap().to_string(),
        content.to_string(),
    )
    .await;

    assert!(res.is_ok(), "Expected save_text_file to succeed: {:?}", res);
    let written = std::fs::read_to_string(&file_path).unwrap();
    assert_eq!(written, content);
}

#[tokio::test]
async fn test_save_text_file_rejects_disallowed_extension() {
    let dir = tempdir().unwrap();
    let file_path = dir.path().join("exploit.sh");

    let res = crate::commands::transfer_commands::save_text_file(
        file_path.to_str().unwrap().to_string(),
        "echo 1".to_string(),
    )
    .await;

    assert!(res.is_err());
    let err = res.unwrap_err();
    assert!(err.contains("not allowed"), "Unexpected error: {}", err);
}

#[tokio::test]
async fn test_save_text_file_rejects_traversal() {
    let res = crate::commands::transfer_commands::save_text_file(
        "../../../etc/malicious.svg".to_string(),
        "<svg></svg>".to_string(),
    )
    .await;

    assert!(res.is_err());
}

#[tokio::test]
async fn test_save_and_read_base64_binary_file_roundtrip_and_guards() {
    use crate::commands::transfer_commands::{read_file_as_base64, save_base64_binary_file};

    let dir = tempdir().unwrap();
    let png_path = dir.path().join("avatar.png");
    let sample_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    let save_res = save_base64_binary_file(
        png_path.to_str().unwrap().to_string(),
        sample_b64.to_string(),
    )
    .await;
    assert!(
        save_res.is_ok(),
        "Expected save_base64_binary_file to succeed: {:?}",
        save_res
    );

    let read_res = read_file_as_base64(png_path.to_str().unwrap().to_string(), None).await;
    assert_eq!(read_res.unwrap(), sample_b64);

    let too_big = read_file_as_base64(png_path.to_str().unwrap().to_string(), Some(10)).await;
    assert!(too_big.is_err());
    assert!(too_big.unwrap_err().contains("exceeds maximum"));

    let traversal =
        save_base64_binary_file("../../../etc/evil.png".to_string(), sample_b64.to_string()).await;
    assert!(traversal.is_err());

    let bad_ext = save_base64_binary_file(
        dir.path().join("payload.sh").to_str().unwrap().to_string(),
        sample_b64.to_string(),
    )
    .await;
    assert!(bad_ext.is_err());
}

#[tokio::test]
async fn test_read_text_file_utf8_and_guards() {
    use crate::commands::transfer_commands::read_text_file;

    let dir = tempdir().unwrap();
    let json_path = dir.path().join("data.json");
    let content = r#"{"greeting":"สวัสดี JSON"}"#;
    std::fs::write(&json_path, content.as_bytes()).unwrap();

    let res = read_text_file(json_path.to_str().unwrap().to_string(), None)
        .await
        .unwrap();
    assert_eq!(res, content);

    let too_big = read_text_file(json_path.to_str().unwrap().to_string(), Some(5)).await;
    assert!(too_big.unwrap_err().contains("exceeds maximum"));

    let invalid_utf8 = dir.path().join("bad.txt");
    std::fs::write(&invalid_utf8, [0xff, 0xfe, 0xfd]).unwrap();
    let err = read_text_file(invalid_utf8.to_str().unwrap().to_string(), None).await;
    assert!(err.unwrap_err().contains("not valid UTF-8"));

    let binary_ext = dir.path().join("image.png");
    std::fs::write(&binary_ext, b"fake png").unwrap();
    let ext_err = read_text_file(binary_ext.to_str().unwrap().to_string(), None).await;
    assert!(ext_err.is_err());

    // Text reads must remain capped at HARD_MAX_TEXT_READ_BYTES (25 MB) even if caller requests 100 MB
    assert_eq!(
        crate::commands::transfer_commands::HARD_MAX_TEXT_READ_BYTES,
        25 * 1024 * 1024
    );
}

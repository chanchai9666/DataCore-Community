import type { Theme } from '@glideapps/glide-data-grid';
import type { AppTheme } from '../../types/theme';

export const lightGridTheme: Partial<Theme> = {
  bgCell: '#ffffff',
  bgCellMedium: '#f7f8fb',
  bgHeader: '#f0f0f2',
  bgHeaderHovered: '#e6e6e9',
  bgHeaderHasFocus: '#e0e0e4',
  borderColor: '#d6d6da',
  horizontalBorderColor: '#e4e4e8',
  textDark: '#1c1c1e',
  textMedium: '#6e6e73',
  textHeader: '#333336',
  textHeaderSelected: '#ffffff',
  accentColor: '#2d6cdf',
  accentLight: '#cfe0fb',
  fontFamily: '-apple-system, "Sukhumvit Set", system-ui, sans-serif',
  baseFontStyle: '12px',
  headerFontStyle: '600 12px',
  editorFontSize: '12px',
  cellHorizontalPadding: 8,
  cellVerticalPadding: 3,
};

export const darkGridTheme: Partial<Theme> = {
  bgCell: '#1e1e20',
  bgCellMedium: '#232325',
  bgHeader: '#2b2b2d',
  bgHeaderHovered: '#343437',
  bgHeaderHasFocus: '#38383c',
  borderColor: '#3e3e42',
  horizontalBorderColor: '#2f2f33',
  textDark: '#e8e8ea',
  textMedium: '#9a9aa0',
  textHeader: '#d0d0d4',
  textHeaderSelected: '#ffffff',
  accentColor: '#4a8bf0',
  accentLight: '#264f8c',
  fontFamily: '-apple-system, "Sukhumvit Set", system-ui, sans-serif',
  baseFontStyle: '12px',
  headerFontStyle: '600 12px',
  editorFontSize: '12px',
  cellHorizontalPadding: 8,
  cellVerticalPadding: 3,
};

export const warmPaperGridTheme: Partial<Theme> = {
  bgCell: '#faf6ef',
  bgCellMedium: '#f5efe4',
  bgHeader: '#dce5d5',
  bgHeaderHovered: '#cfe0c5',
  bgHeaderHasFocus: '#c8e4b8',
  borderColor: '#8f8779',
  horizontalBorderColor: '#cfc6b5',
  textDark: '#1f1e1b',
  textMedium: '#6b655b',
  textHeader: '#1f1e1b',
  textHeaderSelected: '#1f1e1b',
  accentColor: '#4d8b55',
  accentLight: '#dcebd2',
  fontFamily: '-apple-system, "Sukhumvit Set", system-ui, sans-serif',
  baseFontStyle: '12px',
  headerFontStyle: '600 12px',
  editorFontSize: '12px',
  cellHorizontalPadding: 8,
  cellVerticalPadding: 3,
};

export const midnightCassetteGridTheme: Partial<Theme> = {
  bgCell: '#211a30',
  bgCellMedium: '#261e37',
  bgHeader: '#191424',
  bgHeaderHovered: '#261e38',
  bgHeaderHasFocus: '#2e2444',
  borderColor: '#362c4d',
  horizontalBorderColor: '#2d2442',
  textDark: '#f3eefc',
  textMedium: '#a699c2',
  textHeader: '#e4dcf5',
  textHeaderSelected: '#ffffff',
  accentColor: '#ff6b8b',
  accentLight: '#3b2442',
  fontFamily: '-apple-system, "Sukhumvit Set", system-ui, sans-serif',
  baseFontStyle: '12px',
  headerFontStyle: '600 12px',
  editorFontSize: '12px',
  cellHorizontalPadding: 8,
  cellVerticalPadding: 3,
};

export const terracottaZineGridTheme: Partial<Theme> = {
  bgCell: '#fbf8f2',
  bgCellMedium: '#f2ebe0',
  bgHeader: '#ebe1d0',
  bgHeaderHovered: '#e3d5bf',
  bgHeaderHasFocus: '#f4d9cf',
  borderColor: '#24201c',
  horizontalBorderColor: '#cfc4b0',
  textDark: '#24201c',
  textMedium: '#6e6459',
  textHeader: '#24201c',
  textHeaderSelected: '#24201c',
  accentColor: '#d95d39',
  accentLight: '#f4d9cf',
  fontFamily: '-apple-system, "Sukhumvit Set", system-ui, sans-serif',
  baseFontStyle: '12px',
  headerFontStyle: '600 12px',
  editorFontSize: '12px',
  cellHorizontalPadding: 8,
  cellVerticalPadding: 3,
};

export function getGridTheme(theme: AppTheme): Partial<Theme> {
  if (theme === 'dark') return darkGridTheme;
  if (theme === 'warm-paper') return warmPaperGridTheme;
  if (theme === 'midnight-cassette') return midnightCassetteGridTheme;
  if (theme === 'terracotta-zine') return terracottaZineGridTheme;
  return lightGridTheme;
}

export default {
  lightGridTheme,
  darkGridTheme,
  warmPaperGridTheme,
  midnightCassetteGridTheme,
  terracottaZineGridTheme,
  getGridTheme,
};

export const theme = {
  color: {
    surface: '#050506',
    onSurface: '#FFFFFF',
    surfaceSecondary: '#121214',
    onSurfaceSecondary: '#A1A1AA',
    surfaceTertiary: '#1A1A1E',
    onSurfaceTertiary: '#8A8A93',
    brand: '#00FFA3',
    brandSecondary: '#004D31',
    brandTertiary: '#00291A',
    onBrandPrimary: '#000000',
    success: '#28A745',
    warning: '#FFB000',
    error: '#FF453A',
    border: '#27272A',
    borderStrong: '#3F3F46',
    divider: '#18181B',
  },
  spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, '2xl': 32, '3xl': 48 },
  radius: { sm: 6, md: 12, lg: 20, pill: 999 },
  font: {
    display: 'System',
    text: 'System',
  },
};

export type Theme = typeof theme;

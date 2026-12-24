// docs/Vaultkit  DESIGN_SYSTEM.md — import this everywhere, never hardcode hex values in components.
export const palette = {
  dark: {
    bg: '#0e0f11',
    surface: '#16181c',
    surface2: '#1e2128',
    surface3: '#252830',
    border: 'rgba(255,255,255,0.07)',
    border2: 'rgba(255,255,255,0.13)',
    text: '#e8e9eb',
    text2: '#9ca3af',
    text3: '#6b7280',
    accent: '#e8784a',
    accentDim: 'rgba(232,120,74,0.12)',
    success: '#34d399',
    successDim: 'rgba(52,211,153,0.12)',
    warning: '#fbbf24',
    warningDim: 'rgba(251,191,36,0.10)',
    danger: '#f87171',
    dangerDim: 'rgba(248,113,113,0.10)',
    info: '#4a9eff',
    infoDim: 'rgba(74,158,255,0.10)'
  },
  light: {
    bg: '#f5f4f0',
    surface: '#ffffff',
    surface2: '#f0ede6',
    surface3: '#e8e5de',
    border: 'rgba(0,0,0,0.07)',
    border2: 'rgba(0,0,0,0.13)',
    text: '#1a1a1a',
    text2: '#6b7280',
    text3: '#9ca3af',
    accent: '#c5522d',
    accentDim: 'rgba(197,82,45,0.08)',
    success: '#059669',
    successDim: 'rgba(5,150,105,0.08)',
    warning: '#d97706',
    warningDim: 'rgba(217,119,6,0.08)',
    danger: '#dc2626',
    dangerDim: 'rgba(220,38,38,0.08)',
    info: '#2563eb',
    infoDim: 'rgba(37,99,235,0.08)'
  }
} as const;

export type Colors = { [K in keyof (typeof palette)['dark']]: string };

import type { Config } from 'tailwindcss';

/** Theme tokens map to CSS variables so light/dark switch without regenerating classes. */
export const colorTokens = {
  cream: 'var(--cream)',
  paper: 'var(--paper)',
  ink: 'var(--ink)',
  'ink-soft': 'var(--ink-soft)',
  maroon: 'var(--maroon)',
  'maroon-dark': 'var(--maroon-dark)',
  saffron: 'var(--saffron)',
  olive: 'var(--olive)',
  terracotta: 'var(--terracotta)',
  line: 'var(--line)',
} as const;

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: ['class', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: colorTokens,
      fontFamily: {
        display: ['"Playfair Display"', 'Georgia', '"Times New Roman"', 'serif'],
        sans: ['Inter', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'],
      },
      fontSize: {
        xs: ['12px', '1.5'],
        sm: ['14px', '1.6'],
        base: ['16px', '1.6'],
        lg: ['18px', '1.6'],
        '2xl': ['24px', '1.3'],
        '4xl': ['32px', '1.2'],
        '5xl': ['48px', '1.1'],
      },
      borderRadius: { card: '12px', pill: '999px', control: '10px' },
      boxShadow: {
        card: '0 1px 2px rgba(31,26,23,.06), 0 8px 24px rgba(31,26,23,.06)',
      },
      maxWidth: { content: '1200px' },
    },
  },
  plugins: [],
};

export default config;

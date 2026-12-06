import type { Config } from 'tailwindcss'

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        primary: {
          50: '#f0fdf4',
          100: '#dcfce7',
          200: '#bbf7d0',
          300: '#86efac',
          400: '#4ade80',
          500: '#22c55e',
          600: '#16a34a',
          700: '#15803d',
          800: '#166534',
          900: '#14532d',
          950: '#052e16',
        },
        // Neutral foundation: warm off-white canvas + charcoal ink. Green stays the accent.
        canvas: '#f7f7f4',
        ink: { DEFAULT: '#14171c', soft: '#3b4048', muted: '#6b7280' },
        brand: {
          green: '#16a34a',
          'green-dark': '#166534',
          'green-light': '#dcfce7',
        },

        /**
         * App shell palette — the quick-commerce surfaces (delivery bar, rails, item cards).
         *
         * Deep forest rather than the near-black every premium app reaches for, because the green is
         * StudySwaps' own and every competitor in this market is purple or yellow. Lime is reserved:
         * prices, the add control, and the live ETA pulse. Nothing else may use it, which is what
         * makes a price readable at a glance down a scrolling rail.
         */
        forest: {
          DEFAULT: '#0B2B1F',
          700: '#123E2D',
          600: '#1A5440',
          300: '#7FA893',
        },
        /** Warm card surface. Slightly off-white so photographed goods do not glare against it. */
        paper: '#FFFDF7',
        lime: {
          DEFAULT: '#B6F24A',
          600: '#8FD421',
          dark: '#2F4A09',
        },
        sage: '#5E7A6B',
        /** Scarcity only: last one, reserved, just sold. Never decoration. */
        ember: '#FF6B35',
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['var(--font-jakarta)', 'var(--font-inter)', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        '2xl': '1rem',
        '3xl': '1.5rem',
      },
      boxShadow: {
        soft: '0 1px 2px rgba(20,23,28,0.04), 0 8px 24px -12px rgba(20,23,28,0.12)',
        lift: '0 2px 4px rgba(20,23,28,0.04), 0 18px 40px -16px rgba(20,23,28,0.22)',
        card: '0 1px 3px 0 rgba(0,0,0,0.1), 0 1px 2px -1px rgba(0,0,0,0.1)',
        'card-hover': '0 4px 6px -1px rgba(0,0,0,0.1), 0 2px 4px -2px rgba(0,0,0,0.1)',
        modal: '0 20px 60px -10px rgba(0,0,0,0.3)',
      },
      screens: {
        xs: '375px',
        sm: '640px',
        md: '768px',
        lg: '1024px',
        xl: '1280px',
        '2xl': '1536px',
      },
      keyframes: {
        pageIn: { from: { opacity: '0', transform: 'translateY(8px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        float: { '0%,100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-10px)' } },
        pulseRing: { '0%': { transform: 'scale(1)', opacity: '0.6' }, '100%': { transform: 'scale(2.2)', opacity: '0' } },
      },
      animation: {
        'page-in': 'pageIn 0.3s cubic-bezier(0.22,1,0.36,1) both',
        float: 'float 6s ease-in-out infinite',
        'pulse-ring': 'pulseRing 1.8s cubic-bezier(0.22,1,0.36,1) infinite',
      },
      spacing: {
        'safe-bottom': 'env(safe-area-inset-bottom)',
      },
    },
  },
  plugins: [],
}

export default config

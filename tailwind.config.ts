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
        /**
         * Jade — the vivid one, and the colour anything interactive is painted in.
         *
         * Forest gives the palette depth but nothing to look AT: a page of deep green on warm white
         * reads expensive and inert at the same time. Jade is the jewel-toned version of the bright
         * green this app started with — same energy, less grass, and it holds its saturation next to
         * forest instead of fighting it. 600 is the text-safe step (AA on paper); DEFAULT and 400 are
         * for fills and light.
         */
        jade: {
          DEFAULT: '#0E9F63',
          800: '#075C39',
          700: '#0A7A4C',
          600: '#0B8A55',
          400: '#2BC98A',
          300: '#6FE0B0',
          100: '#C6F5DF',
          50: '#E9FBF2',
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
        /** Jade light pooling under an interactive surface. */
        glow: '0 10px 30px -10px rgba(14,159,99,0.55)',
        'glow-lg': '0 18px 48px -12px rgba(14,159,99,0.65)',
        /** Lime, for the accent controls only (prices, add, live state). */
        'glow-lime': '0 12px 34px -10px rgba(182,242,74,0.6)',
        /** Deep forest light, for dark-on-light chrome. */
        'glow-forest': '0 14px 36px -12px rgba(11,43,31,0.85)',
        /** The specular top edge that makes a filled button look lit from above. */
        sheen: 'inset 0 1px 0 0 rgba(255,255,255,0.22), inset 0 -1px 0 0 rgba(0,0,0,0.12)',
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
        /** A highlight travelling across a surface — used once, on the primary call to action. */
        sweep: { '0%': { transform: 'translateX(-120%)' }, '60%,100%': { transform: 'translateX(220%)' } },
        /** Slow drift for the aurora light bleeds behind dark sections. */
        drift: {
          '0%,100%': { transform: 'translate3d(0,0,0) scale(1)' },
          '50%': { transform: 'translate3d(6%,-4%,0) scale(1.12)' },
        },
        glowPulse: { '0%,100%': { opacity: '0.55' }, '50%': { opacity: '0.9' } },
      },
      animation: {
        'page-in': 'pageIn 0.3s cubic-bezier(0.22,1,0.36,1) both',
        float: 'float 6s ease-in-out infinite',
        'pulse-ring': 'pulseRing 1.8s cubic-bezier(0.22,1,0.36,1) infinite',
        sweep: 'sweep 4.5s cubic-bezier(0.22,1,0.36,1) infinite',
        drift: 'drift 18s ease-in-out infinite',
        'glow-pulse': 'glowPulse 3.2s ease-in-out infinite',
      },
      spacing: {
        'safe-bottom': 'env(safe-area-inset-bottom)',
      },
    },
  },
  plugins: [],
}

export default config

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
        /**
         * StudySwaps palette.
         *
         * Violet is the brand and everything interactive; azure supports it; sun is the single
         * attention colour (discounts, badges, the "last one" sticker) and never decorates; grass is
         * reserved for money and delivery success, so a price never has to compete with a promotion.
         *
         * Named by what they are rather than by where they are used, so a component can be read
         * without opening this file.
         */
        violet: {
          DEFAULT: '#673DE6',
          50: '#F3EFFE',
          100: '#E5DCFD',
          200: '#CDBCFA',
          300: '#B098F5',
          400: '#8E6BEE',
          500: '#673DE6',
          600: '#5A2FD8',
          700: '#4A24B8',
          800: '#361B8B',
          900: '#231159',
          950: '#160A3A',
        },
        azure: {
          DEFAULT: '#3B82F6',
          50: '#EFF6FF',
          100: '#DBEAFE',
          300: '#93C5FD',
          500: '#3B82F6',
          600: '#2563EB',
          700: '#1D4ED8',
        },
        /**
         * Sun. The only colour allowed to shout, so it is spent on one thing per card: the discount.
         * `ink` is the text that sits on it — yellow needs a near-black label to reach AA.
         */
        sun: {
          DEFAULT: '#FFC857',
          50: '#FFF9EC',
          100: '#FFEFCB',
          300: '#FFDC94',
          600: '#E9A319',
          700: '#A96F06',
          ink: '#4A3105',
        },
        /** Money, and only money: prices, earnings, "delivered". */
        grass: {
          DEFAULT: '#16A34A',
          50: '#F0FDF4',
          100: '#DCFCE7',
          600: '#16A34A',
          700: '#15803D',
          800: '#166534',
        },
        /** Page background: a faintly violet off-white, so white cards read as lifted off it. */
        canvas: '#F8F8FC',
        /** Card surface. Plain white — product photography sits on it without a cast. */
        paper: '#FFFFFF',
        /** Deep navy with a violet bias, so text belongs to the same family as the brand. */
        ink: { DEFAULT: '#17172B', soft: '#3C3C55', muted: '#6E6E8A' },
        sage: '#7E7E99',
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
        /** Violet light pooling under an interactive surface. */
        glow: '0 10px 30px -10px rgba(103,61,230,0.55)',
        'glow-lg': '0 18px 48px -12px rgba(103,61,230,0.65)',
        /** Sun, for the accent controls only (prices, add, live state). */
        'glow-sun': '0 12px 34px -10px rgba(255,200,87,0.6)',
        /** Deep violet light, for dark-on-light chrome. */
        'glow-deep': '0 14px 36px -12px rgba(22,10,58,0.85)',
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

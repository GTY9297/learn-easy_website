/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  future: {
    // Gate every Tailwind `hover:` utility behind (hover: hover) and (pointer: fine)
    // so touch devices never keep a sticky hover state after a tap.
    hoverOnlyWhenSupported: true,
  },
  theme: {
    extend: {
      colors: {
        void: '#0B1120',
        surface: '#101828',
        'surface-hover': '#141E30',
        line: '#1F2937',
        'ink-soft': '#94A3B8',
        'ink-faint': '#64748B',
        ink: '#F8FAFC',
        leaf: {
          DEFAULT: '#58CC02',
          dark: '#46A302',
          soft: '#E8F9D8',
        },
        sky: {
          DEFAULT: '#1CB0F6',
          dark: '#0B7FB5',
          soft: '#E2F5FF',
        },
        grape: {
          DEFAULT: '#A560FF',
          dark: '#7C3AED',
          soft: '#F1E8FF',
        },
        coral: {
          DEFAULT: '#FF4B4B',
          dark: '#C62828',
          soft: '#FFE4E4',
        },
      },
      fontFamily: {
        display: ['"Fredoka Variable"', 'Fredoka', 'ui-rounded', 'system-ui', 'sans-serif'],
        sans: ['"Nunito Variable"', 'Nunito', 'ui-rounded', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        card: '0 2px 0 rgba(15, 23, 42, 0.4), 0 14px 30px -22px rgba(0, 0, 0, 0.45)',
        'card-hover': '0 18px 36px -22px rgba(0, 0, 0, 0.5)',
        drawer: '0 18px 36px -22px rgba(0, 0, 0, 0.5)',
      },
      keyframes: {
        'pop-in': {
          '0%': { opacity: '0', transform: 'scale(0.96) translateY(8px)' },
          '70%': { transform: 'scale(1.01) translateY(0)' },
          '100%': { opacity: '1', transform: 'scale(1) translateY(0)' },
        },
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(10px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'float-soft': {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-4px)' },
        },
        wiggle: {
          '0%, 100%': { transform: 'rotate(-2deg)' },
          '50%': { transform: 'rotate(2deg)' },
        },
      },
      animation: {
        'pop-in': 'pop-in 220ms ease-out both',
        'fade-up': 'fade-up 280ms ease-out both',
        'float-soft': 'float-soft 3.6s ease-in-out infinite',
        wiggle: 'wiggle 1.5s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#11A046',
          hover: '#0E8A3C',
          tint: '#E8F6EE',
          soft: '#F3FBF6',
        },
        ink: '#0F1419',
        mute: '#536471',
        line: '#EFF3F4',
        canvas: '#FAFAFA',
        warn: '#D97706',
        danger: '#DC2626',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(15, 20, 25, 0.04)',
      },
    },
  },
  plugins: [],
};

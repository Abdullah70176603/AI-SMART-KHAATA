/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        crimson: {
          DEFAULT: '#b91c1c',
          dark: '#7b1110',
          badge: '#dc2626',
        },
        espresso: {
          DEFAULT: '#160c09',
          button: '#0f0b0a',
          card: '#21130f',
        },
        gold: {
          DEFAULT: '#d4af37',
          bright: '#f59e0b',
        },
      },
      fontFamily: {
        display: ['"Arial Black"', 'Impact', 'sans-serif'],
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
}

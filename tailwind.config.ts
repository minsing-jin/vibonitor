import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}"
  ],
  theme: {
    extend: {
      colors: {
        ink: "#101A24",
        mist: "#E9EEF3",
        sea: "#0E7490",
        tide: "#155E75",
        sand: "#F8FAFC",
        coral: "#F97316"
      }
    }
  },
  plugins: []
};

export default config;

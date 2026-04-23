import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}",
    // Scan the shared @vibonitor/ui workspace package (both source and built
    // output) so its class names survive Tailwind's JIT purge when consumed
    // from apps/web.
    "../../packages/ui/src/**/*.{js,ts,jsx,tsx}",
    "../../packages/ui/dist/**/*.{js,mjs}"
  ],
  theme: {
    extend: {
      colors: {
        // Vibonitor palette — reused from root tailwind.config.ts for visual parity.
        ink: "#101A24",
        mist: "#E9EEF3",
        sea: "#0E7490",
        tide: "#155E75",
        sand: "#F8FAFC",
        coral: "#F97316"
      },
      fontFamily: {
        sans: [
          "var(--font-sans)",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "Arial",
          "sans-serif"
        ],
        mono: [
          "var(--font-mono)",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          "monospace"
        ]
      }
    }
  },
  plugins: []
};

export default config;

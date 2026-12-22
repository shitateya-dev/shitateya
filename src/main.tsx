import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/theme.css";
import { App } from "./App";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

if (typeof window !== "undefined") {
  const themeParam = new URLSearchParams(window.location.search).get("theme");
  if (themeParam === "light") {
    document.documentElement.dataset.theme = "light";
  }
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

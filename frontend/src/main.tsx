import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/globals.css";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { installMaintenanceInterceptor } from "./lib/maintenance";

// Przed pierwszym renderem: każde 503 „prace serwisowe” z API przełącza aplikację
// na stronę serwisową (src/lib/maintenance.ts, components/MaintenanceGate.tsx).
installMaintenanceInterceptor();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>
);

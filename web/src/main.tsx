import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const previewDistrict = new URLSearchParams(window.location.search).get("previewDistrict");
const DistrictPreview = React.lazy(() => import("./components/DistrictPreview"));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {previewDistrict === null ? <App /> : (
      <React.Suspense fallback={<p role="status" style={{ padding: 24 }}>Opening the geometry preview…</p>}>
        <DistrictPreview initialDistrict={previewDistrict} />
      </React.Suspense>
    )}
  </React.StrictMode>
);

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ApiFailure } from "./api";
import { Layout } from "./components/Layout";
import { Empty, PageTitle } from "./components/ui";
import "./index.css";
import { Dashboard } from "./pages/Dashboard";
import { Daily } from "./pages/Daily";
import { Imports } from "./pages/Imports";
import { Jobs } from "./pages/Jobs";
import { Offers } from "./pages/Offers";
import { Pipeline } from "./pages/Pipeline";
import { ProspectDetail } from "./pages/ProspectDetail";
import { Prospects } from "./pages/Prospects";
import { Reports } from "./pages/Reports";
import { Settings } from "./pages/Settings";
import { Tasks } from "./pages/Tasks";
import { ScopeProvider } from "./scope";

const qc = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: (n, e) => n < 2 && !(e instanceof ApiFailure && e.status >= 400 && e.status < 500), refetchOnWindowFocus: false },
  },
});

function NotFound() {
  return (
    <>
      <PageTitle>Page introuvable</PageTitle>
      <Empty>Cette adresse ne correspond à aucun écran.</Empty>
    </>
  );
}

const router = createBrowserRouter([
  {
    path: "/",
    element: <Layout />,
    children: [
      { index: true, element: <Dashboard /> },
      { path: "daily", element: <Daily /> },
      { path: "prospects", element: <Prospects /> },
      { path: "prospects/:id", element: <ProspectDetail /> },
      { path: "pipeline", element: <Pipeline /> },
      { path: "tasks", element: <Tasks /> },
      { path: "jobs", element: <Jobs /> },
      { path: "imports", element: <Imports /> },
      { path: "offers", element: <Offers /> },
      { path: "reports", element: <Reports /> },
      { path: "settings", element: <Settings /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ScopeProvider>
        <RouterProvider router={router} />
      </ScopeProvider>
    </QueryClientProvider>
  </StrictMode>,
);

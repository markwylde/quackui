import "./lib/zod-csp"; // must stay first
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { App } from "./App";
import { installBrowserCommands } from "./browser/commands";
import { isEmbedPath } from "./components/embed/embed";
import { isSharePath } from "./components/share/share";
import "@fontsource-variable/inter";
import "./styles.css";

// Share and embed pages have no commands.
const path = window.location.pathname;
if (!isSharePath(path) && !isEmbedPath(path)) installBrowserCommands();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

// A data router, so pages can block navigation (unsaved report changes). App keeps its own
// descendant <Routes>.
const router = createBrowserRouter([{ path: "*", element: <App /> }]);

// biome-ignore lint/style/noNonNullAssertion: root exists in index.html
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);

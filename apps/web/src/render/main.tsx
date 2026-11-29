import "../lib/zod-csp"; // must stay first
import "@fontsource-variable/inter";
import "../styles.css";
import { installRender } from "./render";

installRender(window, document.getElementById("render-root") as HTMLElement);

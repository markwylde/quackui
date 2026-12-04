import { EMBED_PATH } from "@quackui/shared";

const EMBED_PAGE = new RegExp(`^${EMBED_PATH}/([^/]+)/?$`);

/** Whether an address is an embed page, `/embed/<app id>`. */
export const isEmbedPath = (path: string) => EMBED_PAGE.test(path);

/** The app id of an embed page's address, or "" when it has none. */
export const embedAppId = (path: string) => EMBED_PAGE.exec(path)?.[1]?.toLowerCase() ?? "";

/** The theme an embed page asks for with `?theme=`, else the system's. */
export function embedTheme(search: string): "light" | "dark" | "system" {
  const t = new URLSearchParams(search).get("theme");
  return t === "light" || t === "dark" ? t : "system";
}

/** The address a host puts in its iframe, without the token, which follows after `#`. */
export const embedAddress = (appId: string) => `${window.location.origin}${EMBED_PATH}/${appId}`;

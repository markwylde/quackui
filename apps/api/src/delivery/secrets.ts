import { HttpError } from "../http.ts";

const VERSION = "v1:";
const NONCE_BYTES = 12;

/** What can't be done without the key, for its error: "destinations" by default. */
export const secretKeyMissing = (what = "destinations") =>
  new HttpError(
    409,
    "secret_key_missing",
    `QUACKUI_SECRET_KEY isn't configured, so ${what} can't be saved or used`,
  );

export const secretKeyWrong = () =>
  new HttpError(
    409,
    "secret_key_wrong",
    "QUACKUI_SECRET_KEY can't decrypt the stored secrets; restore the key or enter them again",
  );

/**
 * Encrypts stored secrets with QUACKUI_SECRET_KEY (design D2): AES-256-GCM, a random nonce, and
 * the owning row's id and field name as associated data, so a value can't be moved elsewhere.
 */
export class SecretBox {
  private key: Promise<CryptoKey> | null = null;

  constructor(
    private readonly raw: Uint8Array | null,
    /** Named in the missing-key error. */
    private readonly what = "destinations",
  ) {}

  get available(): boolean {
    return this.raw !== null;
  }

  private async load(): Promise<CryptoKey> {
    if (!this.raw) throw secretKeyMissing(this.what);
    this.key ??= crypto.subtle.importKey(
      "raw",
      new Uint8Array(this.raw),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
    return this.key;
  }

  private params(id: string, field: string, iv: Uint8Array<ArrayBuffer>) {
    const additionalData = new TextEncoder().encode(JSON.stringify([id.toLowerCase(), field]));
    return { name: "AES-GCM", iv, additionalData };
  }

  async seal(id: string, field: string, text: string): Promise<string> {
    const key = await this.load();
    const iv = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const body = await crypto.subtle.encrypt(
      this.params(id, field, iv),
      key,
      new TextEncoder().encode(text),
    );
    return VERSION + Buffer.concat([iv, new Uint8Array(body)]).toString("base64");
  }

  async open(id: string, field: string, sealed: string): Promise<string> {
    const key = await this.load();
    if (!sealed.startsWith(VERSION)) throw secretKeyWrong();
    const bytes = new Uint8Array(Buffer.from(sealed.slice(VERSION.length), "base64"));
    try {
      const plain = await crypto.subtle.decrypt(
        this.params(id, field, bytes.slice(0, NONCE_BYTES)),
        key,
        bytes.slice(NONCE_BYTES),
      );
      return new TextDecoder().decode(plain);
    } catch {
      throw secretKeyWrong();
    }
  }
}

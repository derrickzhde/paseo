import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { access, lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { writePrivateFileAtomic } from "../private-files.js";

const sealed = z.object({
  version: z.literal(1),
  storage: z.enum(["external", "keyring"]),
  account: z.string().uuid(),
  nonce: z.string(),
  tag: z.string(),
  ciphertext: z.string(),
});
const envelope = z.discriminatedUnion("storage", [
  sealed,
  z.object({ version: z.literal(1), storage: z.literal("private-file"), data: z.string() }),
]);
type Storage = z.infer<typeof envelope>["storage"];

async function privateFile(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) {
    throw new Error("API credential files must be private regular files.");
  }
  return readFile(path);
}

// Invoke only system tools, with no shell. Keys are passed through stdin, never argv.
async function keyring(account: string, create: boolean) {
  const secret = create ? randomBytes(32).toString("hex") : undefined;
  const mac = process.platform === "darwin";
  const args = mac
    ? ["find-generic-password", "-s", "Paseo-API", "-a", account, "-w"]
    : ["lookup", "application", "paseo", "account", account];
  function run(argv: string[], input?: string) {
    return new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error("API credential keyring unavailable."));
      const child = execFile(
        mac ? "/usr/bin/security" : "/usr/bin/secret-tool",
        argv,
        { encoding: "utf8", timeout: 5000, maxBuffer: 8192 },
        (error, output) => (error ? fail() : resolve(output.trim())),
      );
      child.stdin?.on("error", fail);
      child.stdin?.end(input);
    });
  }
  if (secret) {
    if (mac) await run(["-i"], `add-generic-password -s Paseo-API -a ${account} -w ${secret}\n`);
    else await run(["store", "--label=Paseo API connections", ...args.slice(1)], secret);
  }
  const value = await run(args);
  if (!/^[0-9a-f]{64}$/.test(value) || (secret && value !== secret))
    throw new Error("Invalid API keyring entry.");
  return Buffer.from(value, "hex");
}

async function defaultStorage(): Promise<Storage> {
  if (process.env.PASEO_PROVIDER_KEY_FILE || process.platform === "win32") return "external";
  if (
    process.platform === "darwin" ||
    (process.platform === "linux" &&
      process.env.DBUS_SESSION_BUS_ADDRESS &&
      (await access("/usr/bin/secret-tool").then(
        () => true,
        () => false,
      )))
  )
    return "keyring";
  return "private-file";
}

export class ProviderConnectionVault {
  private readonly path: string;
  private key?: Buffer;
  private account: string = randomUUID();
  storage: Storage = "private-file";

  constructor(
    home: string,
    file: "provider-connections.json" | "usage-sources.json" = "provider-connections.json",
  ) {
    this.path = join(home, file);
  }

  private async masterKey(create: boolean) {
    if (this.key) return this.key;
    if (this.storage === "external") {
      const path = process.env.PASEO_PROVIDER_KEY_FILE;
      if (!path || !isAbsolute(path))
        throw new Error("Configure PASEO_PROVIDER_KEY_FILE on the host.");
      const key = await privateFile(path);
      if (key.length !== 32)
        throw new Error("The provider master key must contain exactly 32 bytes.");
      this.key = key;
    } else {
      this.key = await keyring(this.account, create);
    }
    return this.key;
  }

  async read(): Promise<unknown> {
    let bytes: Buffer;
    try {
      bytes = await privateFile(this.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.storage = await defaultStorage();
        return null;
      }
      throw error;
    }
    const file = envelope.parse(JSON.parse(bytes.toString()));
    this.storage = file.storage;
    if (file.storage === "private-file") {
      if (process.platform === "win32")
        throw new Error("Private file storage requires POSIX permissions.");
      return JSON.parse(file.data);
    }
    this.account = file.account;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      await this.masterKey(false),
      Buffer.from(file.nonce, "base64"),
      { authTagLength: 16 },
    );
    decipher.setAuthTag(Buffer.from(file.tag, "base64"));
    return JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(file.ciphertext, "base64")),
        decipher.final(),
      ]).toString(),
    );
  }

  async write(data: unknown) {
    const contents = JSON.stringify(data);
    if (this.storage === "private-file") {
      await writePrivateFileAtomic(
        this.path,
        JSON.stringify({ version: 1, storage: this.storage, data: contents }),
      );
      return;
    }
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", await this.masterKey(true), nonce);
    const ciphertext = Buffer.concat([cipher.update(contents, "utf8"), cipher.final()]);
    await writePrivateFileAtomic(
      this.path,
      JSON.stringify({
        version: 1,
        storage: this.storage,
        account: this.account,
        nonce: nonce.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64"),
      }),
    );
  }
}

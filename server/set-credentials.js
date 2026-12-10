import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  LOGIN_MAX_LEN,
  LOGIN_MIN_LEN,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  writeAuthCredentials,
} from "./auth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

function parseCliArgs(argv) {
  let login = "";
  let password = "";
  let serverDataDir = process.env.SERVER_DATA_DIR || path.join(projectRoot, "server-data");
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--login" && argv[i + 1] !== undefined) {
      login = argv[++i];
    } else if (arg.startsWith("--login=")) {
      login = arg.slice("--login=".length);
    } else if (arg === "--password" && argv[i + 1] !== undefined) {
      password = argv[++i];
    } else if (arg.startsWith("--password=")) {
      password = arg.slice("--password=".length);
    } else if (arg === "--data-dir" && argv[i + 1] !== undefined) {
      serverDataDir = argv[++i];
    } else if (arg.startsWith("--data-dir=")) {
      serverDataDir = arg.slice("--data-dir=".length);
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    }
  }

  if (!login && positional[0]) login = positional[0];
  if (!password && positional[1]) password = positional[1];
  if (!login && process.env.ADMIN_LOGIN) login = process.env.ADMIN_LOGIN;
  if (!password && process.env.ADMIN_PASSWORD) password = process.env.ADMIN_PASSWORD;

  return { login, password, serverDataDir: path.resolve(serverDataDir) };
}

async function promptHiddenPassword(promptText) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return "";
  }
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    let value = "";
    stdout.write(promptText);
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();

    const onData = (buf) => {
      const str = buf.toString("utf8");
      for (const ch of str) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.removeListener("data", onData);
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(wasRaw);
          stdout.write("\n");
          process.exit(1);
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };

    stdin.on("data", onData);
  });
}

async function runCli() {
  const parsed = parseCliArgs(process.argv.slice(2));
  let { login, password } = parsed;

  if (!login && process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      login = await rl.question(`Новый логин (${LOGIN_MIN_LEN}-${LOGIN_MAX_LEN} символов): `);
    } finally {
      rl.close();
    }
  }

  if (!password && process.stdin.isTTY) {
    password = await promptHiddenPassword(
      `Новый пароль (${PASSWORD_MIN_LEN}-${PASSWORD_MAX_LEN} символов): `
    );
  }

  if (!login || !password) {
    console.error(
      "Использование: npm run set-credentials -- --login <логин> --password <пароль>\n" +
        "или через переменные окружения ADMIN_LOGIN и ADMIN_PASSWORD."
    );
    process.exitCode = 1;
    return;
  }

  const authFilePath = path.join(parsed.serverDataDir, "admin-auth.json");
  await writeAuthCredentials({
    authFilePath,
    login,
    password,
    source: "cli",
  });

  console.log(`[studio-yulia] Учётные данные администратора обновлены (${authFilePath}).`);
  console.log("[studio-yulia] Все предыдущие активные сессии сброшены.");
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  runCli().catch((err) => {
    console.error("[studio-yulia] Ошибка установки учётных данных:", err?.message || err);
    process.exitCode = 1;
  });
}

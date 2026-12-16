import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import type { Server } from "node:http";
import express from "express";
import type { Router } from "express";
import bcrypt from "bcryptjs";

let prisma: typeof import("../db").prisma;
let appServer: Server;
let baseUrl = "";
let otpRecord: Record<string, unknown> | null = null;
let testUser: Record<string, unknown> | null = null;
let loggedOtp = "";
const restorers: Array<() => void> = [];

function stub(target: object, key: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  restorers.push(() => {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  });
}

function stubOtpTransaction() {
  const client = {
    otpCode: {
      count: async ({ where }: { where: Record<string, unknown> }) => prisma.otpCode.count({ where }),
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        if (otpRecord && otpRecord.usedAt === null) Object.assign(otpRecord, data);
        return { count: otpRecord ? 1 : 0 };
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        otpRecord = { id: "otp-1", attempts: 0, usedAt: null, ...data };
        return otpRecord;
      },
      findFirst: async () => {
        if (!otpRecord || otpRecord.usedAt !== null || Number(otpRecord.attempts) >= 5) return null;
        if (new Date(String(otpRecord.expiresAt)).getTime() <= Date.now()) return null;
        return otpRecord;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        if (otpRecord) Object.assign(otpRecord, data);
        return otpRecord;
      },
    },
    user: {
      findUnique: async () => testUser,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        if (testUser) {
          const tokenVersion = data.tokenVersion as { increment?: number } | undefined;
          const { tokenVersion: _version, ...updates } = data;
          Object.assign(testUser, updates);
          if (tokenVersion?.increment) testUser.tokenVersion = Number(testUser.tokenVersion ?? 0) + tokenVersion.increment;
        }
        return testUser;
      },
    },
  };
  stub(prisma, "$transaction", async (operation: (tx: typeof client) => Promise<unknown>) => operation(client));
}

function stubOtpCounts(counter: (where: Record<string, unknown>) => number = () => 0) {
  stub(prisma.otpCode, "count", async ({ where }: { where: Record<string, unknown> }) => counter(where));
}

async function sendRequest(path: string, method: string, body: unknown) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeHash(phone: string, code: string) {
  return crypto.createHmac("sha256", "test-otp-secret").update(`${phone}:${code}`).digest("hex");
}

before(async () => {
  process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:5432/dragonfarm_test";
  process.env.JWT_SECRET = "test-secret-for-route-tests-only";
  process.env.OTP_HASH_SECRET = "test-otp-secret";
  process.env.SMS_PROVIDER = "console";
  process.env.NODE_ENV = "test";
  const [{ prisma: prismaClient }, authModule] = await Promise.all([
    import("../db.js"),
    import("./auth.js"),
  ]);
  prisma = prismaClient;
  const authRouter = authModule.default as unknown as Router;
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  appServer = app.listen(0);
  await new Promise<void>((resolve) => appServer.once("listening", resolve));
  const address = appServer.address();
  if (!address || typeof address === "string") throw new Error("Không lấy được cổng kiểm thử.");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore();
  otpRecord = null;
  testUser = null;
  loggedOtp = "";
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    appServer.close((error) => error ? reject(error) : resolve());
  });
  await prisma.$disconnect();
});

test("đăng nhập email cũ vẫn hoạt động khi tài khoản chưa có số điện thoại", async () => {
  const passwordHash = await bcrypt.hash("123456", 12);
  stub(prisma.user, "findUnique", async ({ where }: { where: { email?: string } }) =>
    where.email === "old@example.com"
      ? { id: "legacy-user", email: "old@example.com", phone: null, passwordHash, name: "Tài khoản cũ", role: "MEMBER", tokenVersion: 0 }
      : null);
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/auth/login", "POST", { phone: "old@example.com", password: "123456" });
  const result = await response.json() as { user: { phone: string | null }; token: string };

  assert.equal(response.status, 200);
  assert.equal(result.user.phone, null);
  assert.ok(result.token);
});

test("đăng nhập vẫn hỗ trợ mã điện thoại cũ không theo định dạng Việt Nam", async () => {
  const passwordHash = await bcrypt.hash("123456", 12);
  stub(prisma.user, "findUnique", async ({ where }: { where: { phone?: string } }) =>
    where.phone === "123456"
      ? { id: "legacy-user", email: null, phone: "123456", passwordHash, name: "Long", role: "MEMBER", tokenVersion: 0 }
      : null);
  stub(prisma.auditLog, "create", async () => ({}));

  const response = await sendRequest("/api/auth/login", "POST", { phone: "123456", password: "123456" });
  const result = await response.json() as { user: { name: string; phone: string }; token: string };

  assert.equal(response.status, 200);
  assert.equal(result.user.name, "Long");
  assert.equal(result.user.phone, "123456");
  assert.ok(result.token);
});

test("OTP trả cùng phản hồi dù số điện thoại có tài khoản hay không", async () => {
  stubOtpCounts();
  stubOtpTransaction();
  let lookupUser: Record<string, unknown> | null = {
    id: "member-1",
    email: null,
    phone: "84912345678",
    name: "Thành viên",
    role: "MEMBER",
    tokenVersion: 0,
  };
  stub(prisma.user, "findUnique", async () => lookupUser);
  stub(prisma.user, "findMany", async () => []);
  stub(console, "info", (_message: string) => {
    loggedOtp = _message.match(/: (\d{6})$/)?.[1] ?? "";
  });

  const existingResponse = await sendRequest("/api/auth/forgot-password", "POST", { phone: "0912 345 678" });
  const existingBody = await existingResponse.json() as { message: string };
  lookupUser = null;
  const unknownResponse = await sendRequest("/api/auth/forgot-password", "POST", { phone: "0987 654 321" });
  const unknownBody = await unknownResponse.json() as { message: string };

  assert.equal(existingResponse.status, 200);
  assert.equal(unknownResponse.status, 200);
  assert.deepEqual(existingBody, unknownBody);
  assert.match(loggedOtp, /^\d{6}$/);
});

test("OTP hết hạn không thể đặt lại mật khẩu", async () => {
  const phone = "84912345678";
  const code = "123456";
  otpRecord = {
    id: "otp-1",
    phone,
    codeHash: makeHash(phone, code),
    expiresAt: new Date(Date.now() - 1000),
    attempts: 0,
    usedAt: null,
  };
  testUser = { id: "member-1", phone, tokenVersion: 0 };
  stubOtpTransaction();

  const response = await sendRequest("/api/auth/reset-password", "POST", { phone, code, newPassword: "654321" });

  assert.equal(response.status, 400);
  assert.equal((await response.json() as { message: string }).message, "Mã xác nhận không hợp lệ, đã hết hạn hoặc đã được sử dụng.");
  assert.equal(testUser.tokenVersion, 0);
});

test("OTP bị khóa sau năm lần nhập sai", async () => {
  const phone = "84912345678";
  otpRecord = {
    id: "otp-1",
    phone,
    codeHash: makeHash(phone, "123456"),
    expiresAt: new Date(Date.now() + 60_000),
    attempts: 0,
    usedAt: null,
  };
  testUser = { id: "member-1", phone, tokenVersion: 0 };
  stubOtpTransaction();

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await sendRequest("/api/auth/reset-password", "POST", { phone, code: "000000", newPassword: "654321" });
    assert.equal(response.status, 400);
  }
  assert.equal(otpRecord.attempts, 5);
  assert.ok(otpRecord.usedAt);
  const correctCodeResponse = await sendRequest("/api/auth/reset-password", "POST", { phone, code: "123456", newPassword: "654321" });
  assert.equal(correctCodeResponse.status, 400);
  assert.equal(testUser.tokenVersion, 0);
});

test("OTP thành công chỉ dùng được một lần và thu hồi token cũ", async () => {
  const phone = "84912345678";
  const code = "123456";
  otpRecord = {
    id: "otp-1",
    phone,
    codeHash: makeHash(phone, code),
    expiresAt: new Date(Date.now() + 60_000),
    attempts: 0,
    usedAt: null,
  };
  testUser = { id: "member-1", phone, tokenVersion: 0, passwordHash: "old-hash" };
  stubOtpTransaction();
  stub(prisma.auditLog, "create", async () => ({}));

  const firstResponse = await sendRequest("/api/auth/reset-password", "POST", { phone, code, newPassword: "654321" });
  assert.equal(firstResponse.status, 200);
  assert.equal(testUser.tokenVersion, 1);
  const newPasswordHash = testUser.passwordHash;
  assert.notEqual(newPasswordHash, "old-hash");
  const replayResponse = await sendRequest("/api/auth/reset-password", "POST", { phone, code, newPassword: "111111" });
  assert.equal(replayResponse.status, 400);
  assert.equal(testUser.passwordHash, newPasswordHash);
});

test("giới hạn OTP theo số điện thoại và IP", async () => {
  let createCalled = false;
  stubOtpTransaction();
  stubOtpCounts((where) => {
    const filter = where.createdAt as { gte: Date };
    if (filter.gte.getTime() < Date.now() - 23 * 60 * 60 * 1000) return 10;
    return "phone" in where ? 3 : 10;
  });
  stub(prisma.otpCode, "create", async () => {
    createCalled = true;
    return {};
  });
  const response = await sendRequest("/api/auth/forgot-password", "POST", { phone: "0912 345 678" });
  assert.equal(response.status, 200);
  assert.ok((await response.json() as { message: string }).message.includes("Nếu số điện thoại"));
  assert.equal(createCalled, false);
});

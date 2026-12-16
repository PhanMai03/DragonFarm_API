import { Response, Router } from "express";
import crypto from "crypto";
import { prisma } from "../db";
import { comparePassword, createToken, hashPassword, requireAuth } from "../auth";
import { recordAudit } from "../audit";
import { normalizeVietnamesePhone } from "../phone";
import { smsProvider } from "../sms";
import { findUserByPhone } from "../users";

const router = Router();
const passwordResetMessage = "Nếu số điện thoại thuộc tài khoản DragonFarm, mã xác nhận sẽ được gửi qua SMS.";
const invalidOtpMessage = "Mã xác nhận không hợp lệ, đã hết hạn hoặc đã được sử dụng.";
const otpLifetimeMs = 10 * 60 * 1000;
const otpHashSecret = process.env.OTP_HASH_SECRET ?? process.env.JWT_SECRET ?? "";
if (!otpHashSecret) throw new Error("Thiếu biến môi trường OTP_HASH_SECRET hoặc JWT_SECRET.");

function hashOtp(phone: string, code: string) {
  return crypto.createHmac("sha256", otpHashSecret).update(`${phone}:${code}`).digest("hex");
}

function safeCompareHash(first: string, second: string) {
  const firstBuffer = Buffer.from(first, "hex");
  const secondBuffer = Buffer.from(second, "hex");
  return firstBuffer.length === secondBuffer.length && crypto.timingSafeEqual(firstBuffer, secondBuffer);
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function genericOtpResponse(res: Response) {
  res.json({ message: passwordResetMessage });
}

// Đăng ký tài khoản MEMBER bằng số điện thoại chuẩn hóa; email chỉ là tùy chọn.
router.post("/register", async (req, res) => {
  try {
    const { phone, email, password, name } = req.body as {
      phone?: string;
      email?: string | null;
      password?: string;
      name?: string;
    };
    const normalizedPhone = normalizeVietnamesePhone(phone);
    const normalizedEmail = email?.trim().toLowerCase() || null;
    if (!normalizedPhone || !password || password.length < 6 || !name?.trim()) {
      res.status(400).json({ message: "Cần số điện thoại hợp lệ, tên và mật khẩu tối thiểu 6 ký tự." });
      return;
    }
    if (normalizedEmail && !isValidEmail(normalizedEmail)) {
      res.status(400).json({ message: "Email không hợp lệ." });
      return;
    }

    const [existingPhoneUser, existingEmailUser] = await Promise.all([
      findUserByPhone(normalizedPhone),
      normalizedEmail ? prisma.user.findUnique({ where: { email: normalizedEmail } }) : Promise.resolve(null),
    ]);
    if (existingPhoneUser || existingEmailUser) {
      res.status(409).json({ message: "Số điện thoại hoặc email đã được sử dụng." });
      return;
    }

    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        phone: normalizedPhone,
        name: name.trim(),
        passwordHash: await hashPassword(password),
      },
    });
    const safeUser = { id: user.id, email: user.email, phone: user.phone, name: user.name, role: user.role, tokenVersion: user.tokenVersion };
    await recordAudit({ userId: user.id, action: "REGISTER", entityType: "User", entityId: user.id, description: "Tài khoản vừa đăng ký bằng số điện thoại." });
    res.status(201).json({ user: safeUser, token: createToken(safeUser) });
  } catch {
    res.status(500).json({ message: "Không thể đăng ký tài khoản." });
  }
});

// Đăng nhập bằng số điện thoại; email cũ chỉ được dùng nếu tài khoản chưa có phone.
router.post("/login", async (req, res) => {
  try {
    const { phone, identifier, email, password } = req.body as {
      phone?: string;
      identifier?: string;
      email?: string;
      password?: string;
    };
    const loginName = (phone ?? identifier ?? email)?.trim();
    let user = null;
    if (loginName) {
      if (loginName.includes("@")) {
        const legacyUser = await prisma.user.findUnique({ where: { email: loginName.toLowerCase() } });
        if (legacyUser?.phone === null) user = legacyUser;
      } else {
        const normalizedPhone = normalizeVietnamesePhone(loginName);
        if (normalizedPhone) {
          user = await findUserByPhone(normalizedPhone);
        } else {
          user = await prisma.user.findUnique({ where: { phone: loginName } });
        }
      }
    }
    if (!user || !password || !(await comparePassword(password, user.passwordHash))) {
      res.status(401).json({ message: "Thông tin đăng nhập không đúng. Tài khoản cũ có thể cần dùng email hoặc mã đăng nhập đã đăng ký trước đây." });
      return;
    }
    const safeUser = { id: user.id, email: user.email, phone: user.phone, name: user.name, role: user.role, tokenVersion: user.tokenVersion };
    await recordAudit({ userId: user.id, action: "LOGIN", entityType: "User", entityId: user.id, description: "Tài khoản vừa đăng nhập." });
    res.json({ user: safeUser, token: createToken(safeUser) });
  } catch {
    res.status(500).json({ message: "Không thể đăng nhập." });
  }
});

// Lấy thông tin tài khoản hiện tại từ JWT.
router.get("/me", requireAuth, (req, res) => res.json({ user: req.user }));

// Đổi mật khẩu và cấp token mới; token cũ bị thu hồi theo tokenVersion.
router.post("/change-password", requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body as { currentPassword?: string; newPassword?: string };
    if (!currentPassword || !newPassword || newPassword.length < 6) {
      res.status(400).json({ message: "Mật khẩu hiện tại và mật khẩu mới tối thiểu 6 ký tự là bắt buộc." });
      return;
    }
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user || !(await comparePassword(currentPassword, user.passwordHash))) {
      res.status(401).json({ message: "Mật khẩu hiện tại không đúng." });
      return;
    }
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(newPassword),
        resetPasswordTokenHash: null,
        resetPasswordExpiresAt: null,
        tokenVersion: { increment: 1 },
      },
    });
    const safeUser = { id: updated.id, email: updated.email, phone: updated.phone, name: updated.name, role: updated.role, tokenVersion: updated.tokenVersion };
    res.json({ message: "Đổi mật khẩu thành công.", token: createToken(safeUser) });
  } catch {
    res.status(500).json({ message: "Không thể đổi mật khẩu." });
  }
});

// Cấp JWT mới cho phiên đăng nhập còn hợp lệ.
router.post("/refresh", requireAuth, (req, res) => {
  res.json({ user: req.user, token: createToken(req.user!) });
});

// Tạo OTP một lần; phản hồi giống nhau cho số có và không có tài khoản.
router.post("/forgot-password", async (req, res) => {
  try {
    const { phone } = req.body as { phone?: string };
    const normalizedPhone = normalizeVietnamesePhone(phone);
    if (!normalizedPhone) { genericOtpResponse(res); return; }
    const now = new Date();
    const requestIp = req.ip || req.socket.remoteAddress || "unknown";
    const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashOtp(normalizedPhone, code);
    const otp = await prisma.$transaction(async (tx) => {
      const [phoneHour, phoneDay, ipHour, ipDay] = await Promise.all([
        tx.otpCode.count({ where: { phone: normalizedPhone, createdAt: { gte: hourAgo } } }),
        tx.otpCode.count({ where: { phone: normalizedPhone, createdAt: { gte: dayAgo } } }),
        tx.otpCode.count({ where: { requestIp, createdAt: { gte: hourAgo } } }),
        tx.otpCode.count({ where: { requestIp, createdAt: { gte: dayAgo } } }),
      ]);
      if (phoneHour >= 3 || phoneDay >= 10 || ipHour >= 10 || ipDay >= 30) return null;
      await tx.otpCode.updateMany({
        where: { phone: normalizedPhone, usedAt: null },
        data: { usedAt: now },
      });
      return tx.otpCode.create({
        data: {
          phone: normalizedPhone,
          codeHash,
          expiresAt: new Date(now.getTime() + otpLifetimeMs),
          requestIp,
        },
      });
    }, { isolationLevel: "Serializable" });
    if (!otp) {
      genericOtpResponse(res);
      return;
    }

    const user = await findUserByPhone(normalizedPhone);
    if (user) {
      try {
        await smsProvider.sendOtp(normalizedPhone, code);
      } catch (error) {
        console.error("Không gửi được OTP DragonFarm:", error);
        await prisma.otpCode.update({ where: { id: otp.id }, data: { usedAt: new Date() } });
      }
    }
    genericOtpResponse(res);
  } catch (error) {
    console.error("Không thể xử lý yêu cầu OTP:", error);
    genericOtpResponse(res);
  }
});

// Đặt lại mật khẩu bằng OTP có hạn 10 phút, tối đa 5 lần thử.
router.post("/reset-password", async (req, res) => {
  try {
    const { phone, code, newPassword } = req.body as { phone?: string; code?: string; newPassword?: string };
    const normalizedPhone = normalizeVietnamesePhone(phone);
    if (!normalizedPhone || typeof code !== "string" || !/^\d{6}$/.test(code) || !newPassword || newPassword.length < 6) {
      res.status(400).json({ message: "Cần số điện thoại, mã OTP 6 số và mật khẩu mới tối thiểu 6 ký tự." });
      return;
    }
    const newPasswordHash = await hashPassword(newPassword);
    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const otp = await tx.otpCode.findFirst({
        where: { phone: normalizedPhone, usedAt: null, expiresAt: { gt: now }, attempts: { lt: 5 } },
        orderBy: { createdAt: "desc" },
      });
      if (!otp) return { kind: "invalid" as const };
      if (!safeCompareHash(otp.codeHash, hashOtp(normalizedPhone, code))) {
        const attempts = otp.attempts + 1;
        await tx.otpCode.update({
          where: { id: otp.id },
          data: { attempts, ...(attempts >= 5 ? { usedAt: now } : {}) },
        });
        return { kind: "invalid" as const };
      }
      const user = await tx.user.findUnique({ where: { phone: normalizedPhone } });
      await tx.otpCode.update({ where: { id: otp.id }, data: { usedAt: now } });
      if (!user) return { kind: "invalid" as const };
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: newPasswordHash,
          resetPasswordTokenHash: null,
          resetPasswordExpiresAt: null,
          tokenVersion: { increment: 1 },
        },
      });
      return { kind: "updated" as const, userId: user.id };
    }, { isolationLevel: "Serializable" });
    if (result.kind === "invalid") {
      res.status(400).json({ message: invalidOtpMessage });
      return;
    }
    await recordAudit({ userId: result.userId, action: "RESET_PASSWORD", entityType: "User", entityId: result.userId, description: "Đặt lại mật khẩu bằng OTP SMS." });
    res.json({ message: "Đặt lại mật khẩu thành công. Vui lòng đăng nhập lại." });
  } catch {
    res.status(500).json({ message: "Không thể đặt lại mật khẩu." });
  }
});

export default router;

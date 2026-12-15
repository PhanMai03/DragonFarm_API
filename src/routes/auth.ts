import { Router } from "express";
import { prisma } from "../db";
import { comparePassword, createToken, hashPassword, requireAuth } from "../auth";

const router = Router();

// Đăng ký tài khoản MEMBER bằng email hoặc số điện thoại.
router.post("/register", async (req, res) => {
  try {
    const { identifier, email, phone, password, name } = req.body as {
      identifier?: string;
      email?: string;
      phone?: string;
      password?: string;
      name?: string;
    };
    const accountName = identifier ?? email ?? phone;
    const normalizedEmail = email?.trim().toLowerCase() ?? (accountName?.includes("@") ? accountName.trim().toLowerCase() : null);
    const normalizedPhone = phone?.trim() ?? (accountName && !accountName.includes("@") ? accountName.trim() : null);
    if ((!normalizedEmail && !normalizedPhone) || !password || !name || password.length < 6) {
      res.status(400).json({ message: "Cần email hoặc số điện thoại, tên và mật khẩu tối thiểu 6 ký tự." });
      return;
    }

    const exists = await prisma.user.findFirst({
      where: {
        OR: [
          ...(normalizedEmail ? [{ email: normalizedEmail }] : []),
          ...(normalizedPhone ? [{ phone: normalizedPhone }] : []),
        ],
      },
    });
    if (exists) {
      res.status(409).json({ message: "Email hoặc số điện thoại đã được sử dụng." });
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
    const safeUser = { id: user.id, email: user.email, phone: user.phone, name: user.name, role: user.role };
    res.status(201).json({ user: safeUser, token: createToken(safeUser) });
  } catch {
    res.status(500).json({ message: "Không thể đăng ký tài khoản." });
  }
});

// Đăng nhập bằng email hoặc số điện thoại và cấp JWT token.
router.post("/login", async (req, res) => {
  try {
    const { identifier, email, password } = req.body as {
      identifier?: string;
      email?: string;
      password?: string;
    };
    const loginName = (identifier ?? email)?.trim();
    const user = loginName
      ? await prisma.user.findFirst({
          where: {
            OR: [
              { email: loginName.toLowerCase() },
              { phone: loginName },
            ],
          },
        })
      : null;
    if (!user || !password || !(await comparePassword(password, user.passwordHash))) {
      res.status(401).json({ message: "Email, số điện thoại hoặc mật khẩu không đúng." });
      return;
    }
    const safeUser = { id: user.id, email: user.email, phone: user.phone, name: user.name, role: user.role };
    res.json({ user: safeUser, token: createToken(safeUser) });
  } catch {
    res.status(500).json({ message: "Không thể đăng nhập." });
  }
});

// Lấy thông tin tài khoản hiện tại từ JWT.
router.get("/me", requireAuth, (req, res) => res.json({ user: req.user }));

export default router;

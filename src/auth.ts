import bcrypt from "bcryptjs";
import jwt, { JwtPayload } from "jsonwebtoken";
import { NextFunction, Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "./db";

const jwtSecret: string = process.env.JWT_SECRET ?? "";
if (!jwtSecret) {
  throw new Error("Thiếu biến môi trường JWT_SECRET.");
}

export type AuthUser = { id: string; email: string | null; phone: string | null; name: string; role: UserRole; tokenVersion?: number };

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function hashPassword(password: string) {
  return bcrypt.hash(password, 12);
}

export function comparePassword(password: string, passwordHash: string) {
  return bcrypt.compare(password, passwordHash);
}

export function createToken(user: AuthUser) {
  return jwt.sign({ sub: user.id, email: user.email, phone: user.phone, name: user.name, role: user.role, ver: user.tokenVersion ?? 0 }, jwtSecret, {
    expiresIn: (process.env.JWT_EXPIRES_IN ?? "7d") as jwt.SignOptions["expiresIn"],
  });
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;

  if (!token) {
    res.status(401).json({ message: "Vui lòng đăng nhập." });
    return;
  }

  try {
    const payload = jwt.verify(token, jwtSecret) as JwtPayload;
    if (typeof payload.sub !== "string") throw new Error("Token không hợp lệ.");

    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) {
      res.status(401).json({ message: "Tài khoản không tồn tại." });
      return;
    }

    if (Number(payload.ver ?? 0) !== user.tokenVersion) {
      res.status(401).json({ message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." });
      return;
    }

    req.user = { id: user.id, email: user.email, phone: user.phone, name: user.name, role: user.role, tokenVersion: user.tokenVersion };
    next();
  } catch {
    res.status(401).json({ message: "Token không hợp lệ hoặc đã hết hạn." });
  }
}

export function requireRole(role: UserRole) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.role !== role) {
      res.status(403).json({ message: "Bạn không có quyền thực hiện thao tác này." });
      return;
    }
    next();
  };
}

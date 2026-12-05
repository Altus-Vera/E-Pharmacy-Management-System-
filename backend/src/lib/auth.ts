import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config.js";

/** Role names as stored in users.user_type. */
export const R = {
  Pharmacist: "Pharmacist",
  StockManager: "StockManager",
  PharmacyManager: "PharmacyManager",
  Admin: "SystemAdministrator",
} as const;
/** Role groups (same as before): POS work, stock work, manager approvals, user admin. */
export const G = {
  Pos: [R.Pharmacist, R.PharmacyManager, R.Admin],
  Stock: [R.StockManager, R.PharmacyManager, R.Admin],
  Manager: [R.PharmacyManager, R.Admin],
  UserAdmin: [R.Admin, R.PharmacyManager],
  AdminOnly: [R.Admin],
};

export interface AuthUser { id: number; username: string; role: string }
declare module "express-serve-static-core" { interface Request { user?: AuthUser } }

export function signToken(u: { id: number; username: string; user_type: string }): string {
  return jwt.sign({ sub: String(u.id), name: u.username, role: u.user_type, user_type: u.user_type }, config.jwt.secret, {
    algorithm: "HS256", expiresIn: config.jwt.expiryMinutes * 60, issuer: config.jwt.issuer, audience: config.jwt.audience,
  });
}

function readToken(req: Request): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7).trim();
  return (req.cookies?.access_token as string | undefined) ?? null;
}

/** Valid JWT (httpOnly cookie, or Authorization: Bearer) → req.user; otherwise 401. */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = readToken(req);
  if (!token) return res.status(401).end();
  try {
    const p = jwt.verify(token, config.jwt.secret, { algorithms: ["HS256"], issuer: config.jwt.issuer, audience: config.jwt.audience }) as jwt.JwtPayload;
    const id = Number(p.sub);
    if (!Number.isInteger(id) || typeof p.role !== "string") return res.status(401).end();
    req.user = { id, username: String(p.name ?? ""), role: p.role };
    next();
  } catch {
    res.status(401).end();
  }
}

/** Signed-in user must have one of the roles; otherwise 403. Use after requireAuth. */
export const requireRoles = (roles: readonly string[]) => (req: Request, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).end();
  if (!roles.includes(req.user.role)) return res.status(403).end();
  next();
};

export const isManager = (req: Request) => !!req.user && (req.user.role === R.PharmacyManager || req.user.role === R.Admin);
export const isAdmin = (req: Request) => req.user?.role === R.Admin;

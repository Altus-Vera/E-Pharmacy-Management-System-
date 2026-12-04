import bcrypt from "bcryptjs";
import { db } from "./knex.js";

/** First run only: the four starting accounts (same as before). Never touches a database that already has users. */
export async function seedIfEmpty(): Promise<void> {
  const row = await db("users").count<{ n: string }[]>({ n: "*" }).first();
  if (Number(row?.n ?? 0) > 0) return;
  const now = new Date();
  const u = (name: string, nic: string, user_type: string, username: string, pw: string, contact_number: string) =>
    ({ name, nic, user_type, username, hashed_password: bcrypt.hashSync(pw, 11), contact_number, is_active: true, created_at: now, updated_at: now });
  await db("users").insert([
    u("System Administrator", "199012345678", "SystemAdministrator", "admin", "Admin@123", "0771234567"),
    u("Pharmacist One", "199112345678", "Pharmacist", "pharmacist", "Pharm@123", "0772345678"),
    u("Stock Manager", "199212345678", "StockManager", "stockmgr", "Stock@123", "0773456789"),
    u("Pharmacy Manager", "199312345678", "PharmacyManager", "manager", "Manager@123", "0774567890"),
  ]);
}

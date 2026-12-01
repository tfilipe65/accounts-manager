"use server";

import { cookies } from "next/headers";
import { cookieDefaults, serverMode } from "@/lib/server-mode";
import { throttleBlocked, throttleFail, throttleClear } from "@/lib/login-throttle";
import crypto from "crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { addCompany, getCompany } from "@/lib/companies";
import { COMPANY_COOKIE } from "@/lib/company-cookie";
import { passwordProblem } from "@/lib/password-policy";
import { createSession } from "@/lib/auth";
import {
  createMasterAdmin,
  createMasterSession,
  destroyMasterSession,
  getMaster,
  hasMasterAdmin,
  verifyMaster,
} from "@/lib/master-admin";

type FormState = { error?: string } | undefined;

/** Open a company. The master administrator goes straight in as that company's admin; anyone else signs in with the company's own users. */
export async function openCompanyAction(slug: string) {
  if (!getCompany(slug)) redirect("/companies");
  (await cookies()).set(COMPANY_COOKIE, slug, cookieDefaults(60 * 60 * 24 * 365));
  const master = await getMaster();
  if (master) {
    await createSession({ id: 0, username: master.username, name: master.name, role: "ADMIN" }, slug, true);
    redirect("/");
  }
  redirect("/login");
}

export async function setupMasterAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (hasMasterAdmin()) return { error: "The administrator account already exists. Sign in instead." };
  if (serverMode()) {
    // On the web server nobody may simply claim the administrator account: it needs the setup code from the server's settings.
    const wanted = process.env.ACCOUNTS_SETUP_CODE ?? "";
    if (!wanted) return { error: "The administrator cannot be created from the web page on this server. It is set up with the server's files." };
    const blocked = await throttleBlocked();
    if (blocked) return { error: blocked };
    const given = String(formData.get("setup_code") || "");
    const a = Buffer.from(given);
    const b = Buffer.from(wanted);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      await throttleFail();
      return { error: "That setup code is not right." };
    }
  }
  const name = String(formData.get("name") || "").trim();
  const username = String(formData.get("username") || "").trim();
  const password = String(formData.get("password") || "");
  const confirm = String(formData.get("confirm") || "");
  if (!name || !username || !password) return { error: "Enter your name, a username and a password." };
  const problem = passwordProblem(password);
  if (problem) return { error: problem };
  if (password !== confirm) return { error: "The two passwords do not match." };
  await createMasterSession(createMasterAdmin({ name, username, password }));
  redirect("/companies");
}

export async function masterLoginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const blocked = await throttleBlocked();
  if (blocked) return { error: blocked };
  const master = verifyMaster(String(formData.get("username") || "").trim(), String(formData.get("password") || ""));
  if (!master) {
    await throttleFail();
    return { error: "Incorrect administrator username or password." };
  }
  await throttleClear();
  await createMasterSession(master);
  redirect("/companies");
}

export async function masterLogoutAction() {
  await destroyMasterSession();
  redirect("/companies");
}

export async function addCompanyAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await getMaster())) return { error: "Only the administrator can add companies." };
  try {
    const template = String(formData.get("template") || "C");
    addCompany(String(formData.get("name") || ""), String(formData.get("description") || ""), (["C", "W", "I", "P", "K"].includes(template) ? template : "C") as "C" | "W" | "I" | "P" | "K");
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not add the company." };
  }
  revalidatePath("/companies");
  return undefined;
}

"use server";

import { revalidatePath } from "next/cache";
import { query, queryOne } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { initialsOf, nextPropertyNo } from "@/lib/property-id";

export type ProjectInput = {
  code: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  status: string | null;
  free_code_1: string | null;
  /** The owner (a client) of a property managed for someone: whose money the property's account holds. */
  owner_customer_id: number | null;
  /** The balance the owner agreed to keep in the account; a statement shows the top-up needed to get back to it. */
  minimum_balance: number | null;
  /** Shown on reports in place of the owner's name (CP001). Left empty, it is made from the owner's initials. */
  property_no: string | null;
};

export type Project = ProjectInput & { id: number };

export async function getProject(id: number): Promise<Project | null> {
  await requireSession();
  const p = await queryOne<Project & { minimum_balance: string | null }>("SELECT * FROM projects WHERE id = $1", [id]);
  return p ? { ...p, minimum_balance: p.minimum_balance != null ? Number(p.minimum_balance) : null } : null;
}

/** The next number in the one running sequence of property IDs (the highest number in use, plus one). */
export async function getNextPropertySequence(): Promise<number> {
  await requireSession();
  const used = (await query<{ property_no: string }>("SELECT property_no FROM projects WHERE property_no IS NOT NULL")).map((r) => r.property_no);
  return Number(nextPropertyNo("XX", used).slice(2));
}

/** Gives a property its ID from the owner's initials when it has an owner and no ID yet. Returns the ID it now has. */
async function ensurePropertyNo(id: number): Promise<string | null> {
  const p = await queryOne<{ property_no: string | null; owner: string | null }>(
    "SELECT p.property_no, c.name AS owner FROM projects p LEFT JOIN customers c ON c.id = p.owner_customer_id WHERE p.id = $1",
    [id]
  );
  if (!p) return null;
  if (p.property_no || !p.owner) return p.property_no;
  const used = (await query<{ property_no: string }>("SELECT property_no FROM projects WHERE property_no IS NOT NULL")).map((r) => r.property_no);
  const no = nextPropertyNo(initialsOf(p.owner), used);
  await query("UPDATE projects SET property_no = $2 WHERE id = $1", [id, no]);
  return no;
}

function cleanNo(v: string | null): string | null {
  const t = (v ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return t || null;
}

async function assertNoFree(no: string | null, exceptId: number | null): Promise<void> {
  if (!no) return;
  const taken = await queryOne<{ code: string }>("SELECT code FROM projects WHERE property_no = $1 AND ($2::int IS NULL OR id <> $2)", [no, exceptId]);
  if (taken) throw new Error(`The property ID ${no} is already used by ${taken.code}.`);
}

export async function createProject(input: ProjectInput): Promise<number> {
  await requireSession();
  const no = cleanNo(input.property_no);
  await assertNoFree(no, null);
  const row = await queryOne<{ id: number }>(
    `INSERT INTO projects (code, name, start_date, end_date, status, free_code_1, owner_customer_id, minimum_balance, property_no) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [input.code, input.name, input.start_date, input.end_date, input.status, input.free_code_1, input.owner_customer_id, input.minimum_balance, no]
  );
  await ensurePropertyNo(row!.id);
  revalidatePath("/projects");
  return row!.id;
}

export async function updateProject(id: number, input: ProjectInput): Promise<void> {
  await requireSession();
  const no = cleanNo(input.property_no);
  await assertNoFree(no, id);
  await query(`UPDATE projects SET code=$2, name=$3, start_date=$4, end_date=$5, status=$6, free_code_1=$7, owner_customer_id=$8, minimum_balance=$9, property_no=$10 WHERE id=$1`, [
    id,
    input.code,
    input.name,
    input.start_date,
    input.end_date,
    input.status,
    input.free_code_1,
    input.owner_customer_id,
    input.minimum_balance,
    no,
  ]);
  await ensurePropertyNo(id);
  revalidatePath("/projects");
  revalidatePath(`/projects/${id}`);
}

/**
 * Gives every property that has an owner but no ID its ID: the owner's two initials and the next number in ONE running
 * sequence. The oldest property (the one with the oldest entry) gets 001, the next 002, and so on up the list, so the
 * numbers follow the history. A property with no entries yet comes last. Returns how many were numbered.
 */
export async function assignMissingPropertyNumbers(): Promise<number> {
  await requireSession();
  const todo = await query<{ id: number }>(
    `SELECT p.id
     FROM projects p
     LEFT JOIN (
       SELECT bp.project_id, MIN(bt.payment_date) AS first_entry
       FROM bank_transactions bt JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
       WHERE bp.project_id IS NOT NULL GROUP BY bp.project_id
     ) f ON f.project_id = p.id
     LEFT JOIN (
       -- the opening balances are all dated the first day, so the oldest real invoice settles ties
       SELECT project_id, MIN(d) AS first_invoice FROM (
         SELECT l.project_id, pi.date AS d FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id
         UNION ALL
         SELECT l.project_id, si.date FROM sales_invoice_lines l JOIN sales_invoices si ON si.id = l.sales_invoice_id
       ) x WHERE project_id IS NOT NULL GROUP BY project_id
     ) i ON i.project_id = p.id
     WHERE p.property_no IS NULL AND p.owner_customer_id IS NOT NULL
     ORDER BY f.first_entry NULLS LAST, i.first_invoice NULLS LAST, p.start_date NULLS LAST, p.id`
  );
  let n = 0;
  for (const t of todo) if (await ensurePropertyNo(t.id)) n++;
  revalidatePath("/projects");
  revalidatePath("/owners");
  revalidatePath("/reports");
  return n;
}

export async function deleteProject(id: number): Promise<void> {
  await requireSession();
  await query("DELETE FROM projects WHERE id = $1", [id]);
  revalidatePath("/projects");
}

"use server";

import { revalidatePath } from "next/cache";
import { query, queryOne } from "@/lib/db";
import { requireSession } from "@/lib/auth";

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
};

export type Project = ProjectInput & { id: number };

export async function getProject(id: number): Promise<Project | null> {
  await requireSession();
  const p = await queryOne<Project & { minimum_balance: string | null }>("SELECT * FROM projects WHERE id = $1", [id]);
  return p ? { ...p, minimum_balance: p.minimum_balance != null ? Number(p.minimum_balance) : null } : null;
}

export async function createProject(input: ProjectInput): Promise<number> {
  await requireSession();
  const row = await queryOne<{ id: number }>(
    `INSERT INTO projects (code, name, start_date, end_date, status, free_code_1, owner_customer_id, minimum_balance) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [input.code, input.name, input.start_date, input.end_date, input.status, input.free_code_1, input.owner_customer_id, input.minimum_balance]
  );
  revalidatePath("/projects");
  return row!.id;
}

export async function updateProject(id: number, input: ProjectInput): Promise<void> {
  await requireSession();
  await query(`UPDATE projects SET code=$2, name=$3, start_date=$4, end_date=$5, status=$6, free_code_1=$7, owner_customer_id=$8, minimum_balance=$9 WHERE id=$1`, [
    id,
    input.code,
    input.name,
    input.start_date,
    input.end_date,
    input.status,
    input.free_code_1,
    input.owner_customer_id,
    input.minimum_balance,
  ]);
  revalidatePath("/projects");
  revalidatePath(`/projects/${id}`);
}

export async function deleteProject(id: number): Promise<void> {
  await requireSession();
  await query("DELETE FROM projects WHERE id = $1", [id]);
  revalidatePath("/projects");
}

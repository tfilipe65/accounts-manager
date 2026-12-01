"use client";

import { createContext, useContext } from "react";
import { taxify, type TaxLabel } from "@/lib/tax-label";
import { singular } from "@/lib/singular";

const Ctx = createContext<TaxLabel>("IVA");
const ProjectCtx = createContext<string>("Projects");

/** Makes the company's choices (IVA or VAT, and what it calls a project) available to every client component. */
export function TaxLabelProvider({ tax, project = "Projects", children }: { tax: TaxLabel; project?: string; children: React.ReactNode }) {
  return (
    <Ctx.Provider value={tax}>
      <ProjectCtx.Provider value={project}>{children}</ProjectCtx.Provider>
    </Ctx.Provider>
  );
}

/** What the company calls one project: "Property", "Project", ... */
export function useProjectWord(): string {
  return singular(useContext(ProjectCtx));
}

/** `const tx = useTx();` then `tx("VAT %")` shows "IVA %" or "VAT %" as the company chose. */
export function useTx(): (text: string) => string {
  const tax = useContext(Ctx);
  return (text) => taxify(text, tax);
}

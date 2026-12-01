import TableFilter from "@/components/TableFilter";
import Link from "next/link";
import { query } from "@/lib/db";
import { formatDate } from "@/lib/formatters";
import { deleteProjectAction, assignPropertyNumbersAction } from "@/lib/actions/project-form-actions";
import { isPropertyMode } from "@/lib/actions/property-actions";
import { getLabels } from "@/lib/labels";
import { singular } from "@/lib/singular";

type Project = {
  id: number;
  code: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  status: string | null;
  property_no: string | null;
  has_owner: boolean;
};

export default async function ProjectsPage() {
  const labels = await getLabels();
  const propertyMode = await isPropertyMode();
  const projects = await query<Project>("SELECT id, code, name, start_date, end_date, status, property_no, owner_customer_id IS NOT NULL AS has_owner FROM projects ORDER BY start_date, code");
  const missing = projects.filter((p) => !p.property_no && p.has_owner).length;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-primary">{labels.project}</h1>
        <TableFilter placeholder="Search by code, name, status…" />
        <div className="flex items-center gap-4">
          <span className="text-sm text-neutral-600">{projects.length} {labels.project.toLowerCase()}</span>
          {propertyMode && missing > 0 && (
            <form action={assignPropertyNumbersAction}>
              <button type="submit" className="rounded-md border border-primary px-3 py-2 text-sm font-semibold text-primary hover:bg-background" title="Gives every property with an owner an ID made from the owner's initials: CP001, CP002…">
                Assign property IDs ({missing})
              </button>
            </form>
          )}
          <Link href="/projects/new" className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark">
            + New {singular(labels.project).toLowerCase()}
          </Link>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table data-filter-table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              {propertyMode && <th className="px-4 py-2">Property ID</th>}
              <th className="px-4 py-2">Code</th>
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2">Start</th>
              <th className="px-4 py-2">End</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {projects.map((p) => (
              <tr key={p.id} className="hover:bg-background">
                {propertyMode && <td className="px-4 py-2 font-mono text-xs">{p.property_no}</td>}
                <td className="px-4 py-2 font-medium">
                  <Link href={`/projects/${p.id}`} className="text-primary hover:underline">
                    {p.code}
                  </Link>
                </td>
                <td className="px-4 py-2">{p.name}</td>
                <td className="px-4 py-2">{p.start_date ? formatDate(p.start_date) : ""}</td>
                <td className="px-4 py-2">{p.end_date ? formatDate(p.end_date) : ""}</td>
                <td className="px-4 py-2">{p.status}</td>
                <td className="px-4 py-2 text-right">
                  <div className="flex items-center justify-end gap-3">
                    <Link href={`/projects/${p.id}`} className="text-xs text-primary hover:underline">
                      Edit
                    </Link>
                    <form action={deleteProjectAction.bind(null, p.id)}>
                      <button type="submit" className="text-xs text-neutral-500 hover:text-red-700">
                        Delete
                      </button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

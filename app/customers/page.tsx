import TableFilter from "@/components/TableFilter";
import { taxify } from "@/lib/tax-label";
import Link from "next/link";
import { query } from "@/lib/db";
import { getLabels } from "@/lib/labels";
import { deleteCustomerAction } from "@/lib/actions/customer-form-actions";

type Customer = {
  id: number;
  name: string;
  city: string | null;
  country: string | null;
  contact: string | null;
  telephone: string | null;
  email: string | null;
  vat_number: string | null;
};

export default async function CustomersPage() {
  const taxLabel = (await getLabels()).tax;
  const tx = (s: string) => taxify(s, taxLabel);
  const labels = await getLabels();
  const customers = await query<Customer>(
    "SELECT id, name, city, country, contact, telephone, email, vat_number FROM customers ORDER BY name"
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-primary">{labels.client}</h1>
        <TableFilter placeholder="Search by name, town, phone, email…" />
        <div className="flex items-center gap-4">
          <span className="text-sm text-neutral-600">{customers.length} {labels.client.toLowerCase()}</span>
          <Link href="/customers/new" className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark">
            + New {labels.client.toLowerCase().replace(/s$/, "")}
          </Link>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table data-filter-table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2">City</th>
              <th className="px-4 py-2">Country</th>
              <th className="px-4 py-2">Contact</th>
              <th className="px-4 py-2">Telephone</th>
              <th className="px-4 py-2">Email</th>
              <th className="px-4 py-2">{tx("VAT Number")}</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {customers.map((c) => (
              <tr key={c.id} className="hover:bg-background">
                <td className="px-4 py-2 font-medium">
                  <Link href={`/customers/${c.id}`} className="text-primary hover:underline">
                    {c.name}
                  </Link>
                </td>
                <td className="px-4 py-2">{c.city}</td>
                <td className="px-4 py-2">{c.country}</td>
                <td className="px-4 py-2">{c.contact}</td>
                <td className="px-4 py-2">{c.telephone}</td>
                <td className="px-4 py-2">{c.email}</td>
                <td className="px-4 py-2">{c.vat_number}</td>
                <td className="px-4 py-2 text-right">
                  <div className="flex items-center justify-end gap-3">
                    <Link href={`/customers/${c.id}`} className="text-xs text-primary hover:underline">
                      Edit
                    </Link>
                    <form action={deleteCustomerAction.bind(null, c.id)}>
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

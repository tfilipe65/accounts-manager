import ProjectForm from "@/components/ProjectForm";
import { createProjectFormAction } from "@/lib/actions/project-form-actions";
import { listCustomerOptions } from "@/lib/actions/reference-actions";
import { isPropertyMode } from "@/lib/actions/property-actions";
import { getNextPropertySequence } from "@/lib/actions/project-actions";
import { getLabels } from "@/lib/labels";
import { singular } from "@/lib/singular";

export default async function NewProjectPage() {
  const word = singular((await getLabels()).project);
  const [owners, ownerMode, nextSeq] = await Promise.all([listCustomerOptions(), isPropertyMode(), getNextPropertySequence()]);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold text-primary">New {word.toLowerCase()}</h1>
      <div className="rounded-lg border border-line bg-surface p-6">
        <ProjectForm action={createProjectFormAction} owners={owners} ownerMode={ownerMode} nextSeq={nextSeq} />
      </div>
    </div>
  );
}

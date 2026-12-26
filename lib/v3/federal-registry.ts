import directory from "./cases/federal.json";
import registry from "./cases/federal-registry.json";

// Each source was collected independently. The rebuild checks every shared
// label before reusing strings from the smaller website directory.
const { additional, ...metadata } = registry;
export const registrySource = metadata;
const extra = new Map(Object.entries(additional).flatMap(
  ([organization, names]) => names.map(name => [name, organization] as const)
));

export function directoryAgency(domain: string) {
  return Object.hasOwn(directory.roots, domain) ?
    directory.agencies[directory.roots[domain as keyof typeof directory.roots]] : undefined;
}

// Exact registry keys only. Callers accepting a homepage may strip www.
export function federalRegistration(domain: string) {
  const organization = directoryAgency(domain) ?? extra.get(domain);
  if (!organization) return null;
  const { asOf, source, sha256 } = registry;
  return { domain, organization, asOf, source, sha256 };
}

export type Registration = NonNullable<ReturnType<typeof federalRegistration>>;

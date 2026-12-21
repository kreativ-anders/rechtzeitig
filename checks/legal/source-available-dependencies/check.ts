import { defineRepoCheck, dependencyLicenseResult, licenseFamilies, offending, unavoidable, type Classified } from "../../../src/sdk.ts";

const restricted = (t: Classified) => t.category === "source_available";
/** Families of data/licenses.yml `source_available`, each with its own explanation in lang/*.yml. A classified term always has one of them, so the fallback is only a guard. */
const FAMILIES = licenseFamilies("source_available");

export default defineRepoCheck({
  run(repo) {
    return dependencyLicenseResult(repo, (license) => {
      if (!unavoidable(license, restricted)) return undefined;
      const family = offending(license, restricted)?.family ?? "";
      return FAMILIES.includes(family) ? family : "proprietary";
    });
  },
});

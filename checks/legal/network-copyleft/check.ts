import { defineRepoCheck, dependencyLicenseResult, licenseFamilies, msg, networkCopyleft, offending, readLicense, unavoidable } from "../../../src/sdk.ts";

/** Families of data/licenses.yml `network_copyleft`, each with its own explanation in lang/*.yml. A classified term always has one of them, so `other` is only a guard. */
const FAMILIES = licenseFamilies("network_copyleft");

export default defineRepoCheck({
  run(repo) {
    // A project under a network copyleft license already offers its source to users.
    if (readLicense(repo.license).alternatives.flat().some(networkCopyleft)) {
      const result = dependencyLicenseResult(repo, () => undefined);
      return result.status === "pass" ? { ...result, message: msg("project_network", { project: repo.license }) } : result;
    }
    return dependencyLicenseResult(repo, (license) => {
      if (!unavoidable(license, networkCopyleft)) return undefined;
      const family = offending(license, networkCopyleft)?.family ?? "";
      return FAMILIES.includes(family) ? family : "other";
    });
  },
});

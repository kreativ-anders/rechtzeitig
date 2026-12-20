import { defineRepoCheck, dependencyLicenseResult, msg, networkCopyleft, offending, readLicense, unavoidable } from "../../../src/sdk.ts";

/** Families with their own explanation in lang/*.yml; the rest use `other`. */
const FAMILIES = ["agpl", "eupl", "osl"];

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

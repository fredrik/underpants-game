// Imports a module that is not there.
import { plan } from "./no_such_module.ts";

export default function () {
  return plan();
}

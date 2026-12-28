// Tests only: the home folder the system has for this account becomes SHIPFR_TEST_ACCOUNT_HOME, or none when that is
// empty, so that a run with an empty HOME never finds the real one (SHIP-646). Loaded with `--import`, through
// NODE_OPTIONS; it throws without the variable, before anything of ShipFR runs.
import os from "node:os";
import process from "node:process";

const home = process.env.SHIPFR_TEST_ACCOUNT_HOME;
if (home === undefined) throw new Error("SHIPFR_TEST_ACCOUNT_HOME is not set");
const { userInfo } = os;
os.userInfo = ((options?: never) => {
	if (home === "") throw new Error("no entry for this account");
	return { ...userInfo(options), homedir: home };
}) as typeof os.userInfo;

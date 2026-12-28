// What another computer is told of a link (ADR 0034): the service knows the store, not core.
export { withoutTargets } from "@shipfr/core";
export {
	ACTIVITY_FILE,
	ACTIVITY_RETENTION_MS,
	ACTIVITY_SCHEMA_VERSION,
	type ActivityStoreOptions,
	createFileActivityStore,
	type FileActivityStore,
} from "./activity-store.ts";
export { type AgentsFileOptions, createFileAgents } from "./agents.ts";
export {
	createShipfrFilesReader,
	createZipWriter,
	type ZipHandle,
	type ZipWriterOptions,
} from "./archive.ts";
export { createBacklogReader } from "./backlog-folder.ts";
export { createBackupFolder, createBackupKeyReader } from "./backups.ts";
export { BROWSER_KEY_FILE, type BrowserKey, createBrowserKey } from "./browser-key.ts";
export { createBundleReader } from "./bundle-file.ts";
export {
	type ClientConfigCheckout,
	type ClientConfigFile,
	type ClientConfigFormat,
	type ClientEntryState,
	type EntryPlan,
	entryOf,
	entrySnippet,
	entryState,
	type IsOlder,
	missingEnv,
	PROJECT_CONFIG_MAX_BYTES,
	type ProjectClientConfig,
	planEntry,
	readClientConfig,
	readProjectClientConfig,
	sameEntry,
	serversAt,
	shownEntry,
	writeClientEntry,
} from "./client-config.ts";
export { type ContentStoreOptions, createFileContentStore } from "./content-store.ts";
export {
	type DataFolderInput,
	isAbsolutePath,
	leftByEmptyHome,
	resolveDataFolder,
} from "./data-folder.ts";
export {
	createDiagnosticsFiles,
	DIAGNOSTICS_DATA_FILES,
	type DiagnosticsFiles,
} from "./diagnostics-files.ts";
export {
	type FileOps,
	fileOpsFor,
	HELD_FILE_BOUND_MS,
	type HeldFileRetry,
	nodeFileOps,
	retryHeldFiles,
	type WriteHandle,
} from "./file-ops.ts";
export { createGitReader, type GitReaderOptions } from "./git.ts";
export {
	createHealthFiles,
	findShipfr,
	type HealthFiles,
	isInside,
	leadsToShipfr,
	ownPathLeadsAlike,
} from "./health-files.ts";
export { createHolderTokens, HOLDERS_FOLDER, type HolderTokens } from "./holder-tokens.ts";
export { createHomeFolders, type HomeFoldersOptions } from "./home.ts";
export {
	createFileSearchIndex,
	type FileSearchIndex,
	INDEX_FILE,
	INDEX_SCHEMA_VERSION,
	type SearchIndexOptions,
} from "./index-store.ts";
export {
	type InstalledShipfr,
	installedShipfr,
	isGone,
	type RefusedShipfr,
} from "./installed-shipfr.ts";
export { elsewhere, isProcessAlive, type LockFrom } from "./lock.ts";
export { createMachinePaths } from "./machine-paths.ts";
export { findProgram } from "./programs.ts";
export { createFileProjectLocks } from "./project-locks.ts";
export {
	createFileLimits,
	createFileRegistry,
	createFileRetention,
	createServiceSettings,
	createSettingsFile,
	type RegistryOptions,
	type ServiceSettingsFile,
} from "./registry.ts";
export { createBackupArchiveReader, createRestoreFolders } from "./restore-files.ts";
export { createReviewSeals, createSealChecks, REVIEW_KEY_FILE } from "./review-key.ts";
export {
	createFileRuntimeStore,
	type FileRuntimeStore,
	RECEIPT_RETENTION_MS,
	RUNTIME_FILE,
	RUNTIME_SCHEMA_VERSION,
	type RuntimeStoreOptions,
} from "./runtime-store.ts";
export {
	createLiveCredentials,
	createServiceFiles,
	type ExaminedServiceFiles,
	HANDOVER_MS,
	type ServiceClaim,
	type ServiceFiles,
	type ServiceFilesState,
	type ServiceHandover,
	type ServiceLock,
	type ServiceRecord,
	type ServiceStarted,
	type StaleFiles,
	serviceLockFor,
	staleFiles,
	stoppedCleanly,
} from "./service-files.ts";
export { createSiteFolderWriter, type SiteFolderOptions } from "./site-folder.ts";
export { STALE_LOCKS_FILE } from "./stale-locks.ts";
export { createTrustedKeys } from "./trusted-keys.ts";
export {
	type DocumentsHint,
	type FolderHint,
	type FolderWatch,
	MOUNT_FOLDER_CAP,
	type WatchOptions,
	watchProjectFolders,
} from "./watch.ts";
export {
	type AclRun,
	type AclTools,
	ADMINISTRATORS_SID,
	daclOf,
	type FolderAcl,
	type FolderAclRead,
	type FolderGuard,
	folderGuardFor,
	makeDataFolder,
	makeDataFolderSync,
	nodeFolderGuard,
	noFolderGuard,
	protectArguments,
	protectCommand,
	SYSTEM_SID,
	savedSddl,
	whoamiSid,
	windowsFolderGuard,
	windowsSystemRoot,
	windowsTool,
} from "./windows-acl.ts";
export {
	openZip,
	openZipFile,
	type ZipArchive,
	type ZipEntry,
	type ZipNameCollision,
	type ZipReaderOptions,
	type ZipRefusal,
	type ZipSource,
} from "./zip-reader.ts";

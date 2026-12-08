import {
	type BackupKeyTrusted,
	type Outcome,
	REQUESTS_FOLDER,
	REVIEWS_FOLDER,
	type TrustBackupKeyInput,
	type TrustedReview,
} from "@shipfr/contracts";
import { parseSource, resolutionSealMessage, reviewSealMessage } from "@shipfr/markdown";
import { compare, digestOf } from "./export-archive.ts";
import { failure, success } from "./outcome.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";
import { type RestorePorts, verifiedAtSource, withCheckedBackup } from "./restore.ts";
import { wholeSeconds } from "./time.ts";

// ADR 0032, step 7, and `shipfr backup trust`: a backup's review key trusted for the registered project it was
// restored as, only for the reviews and request resolutions the backup carried as verified, whose bytes here are the
// backup's and whose seal the key makes. Only the CLI's own process runs this, after a person at a terminal confirms;
// no route or tool reaches it. The key's bytes go only to `review-keys/<key_id>.key`.

/** The most bytes of a review read to check its seal: a sealed file is far smaller. */
const REVIEW_MAX_BYTES = 16 * 1024 * 1024;

export async function trustBackupKey(
	ports: RestorePorts,
	input: TrustBackupKeyInput,
): Promise<Outcome<BackupKeyTrusted>> {
	return withCheckedBackup(ports, "/", input.backup, async (checked) => {
		const { manifest, key } = checked;
		const keyId = manifest.review_key.key_id;
		if (key === null || keyId === null) {
			return failure(
				"invalid_input",
				`${checked.path} holds no review key (it was made with --no-review-key), so there is nothing to trust. Nothing was written.`,
				{
					hint: "Approve the restored plans again in a terminal (`shipfr issue approve`).",
					details: { path: checked.path },
				},
			);
		}
		const uid = manifest.project.uid;
		const entry = (await ports.registry.read()).entries.find((each) => each.uid === uid);
		if (entry === undefined) {
			return failure(
				"project.not_registered",
				`The backup's project (uid ${uid}) isn't registered here, so its key can't be trusted for it. Nothing was written.`,
				{
					hint: `Restore it first: \`shipfr backup restore ${checked.path}\`.`,
					details: { uid },
				},
			);
		}
		const descriptor = await ports.content.readDescriptor(entry.path);
		if (descriptor.kind !== "read" || !descriptor.source.ok || descriptor.source.data.uid !== uid) {
			return failure(
				"invalid_input",
				`The project registered as uid ${uid} has no readable ${DESCRIPTOR_FILE} of that UID at ${entry.path}, so no key was trusted. Nothing was written.`,
				{ details: { uid, path: entry.path } },
			);
		}
		const project = {
			uid,
			key: manifest.project.key,
			name: manifest.project.name,
			path: entry.path,
		};
		const answer = (
			trust: BackupKeyTrusted["trust"],
			reviews: readonly TrustedReview[],
		): Outcome<BackupKeyTrusted> =>
			success({
				mode: input.mode,
				key_id: keyId,
				project,
				backup_created_at: manifest.created_at,
				trust,
				reviews,
			});

		const own = await ports.backup.key.readKey().catch(() => ({ kind: "none" }) as const);
		if (own.kind === "read" && own.keyId === keyId) return answer("own_key", []);

		// The reviews the key may verify here: verified on the source, the same bytes in the manifest and here, and its
		// seal made by this key now.
		const hashes = new Map(checked.files.map((file) => [file.path, file.sha256]));
		const reviews: TrustedReview[] = [];
		for (const seal of verifiedAtSource(checked)) {
			const sha256 = hashes.get(seal.path);
			if (sha256 === undefined) continue;
			const name = seal.path.slice(seal.path.lastIndexOf("/") + 1);
			const review = seal.path === `${REVIEWS_FOLDER}/${name}`;
			if (!review && seal.path !== `${REQUESTS_FOLDER}/${name}`) continue;
			const read = await ports.backup.files.readShipfrFile(entry.path, seal.path, REVIEW_MAX_BYTES);
			if (read.kind !== "read" || digestOf(read.bytes) !== sha256) continue;
			const source = parseSource(read.bytes);
			if (!source.ok || typeof source.data.seal !== "string") continue;
			const message = review
				? reviewSealMessage(source.data, source.body)
				: resolutionSealMessage(source.data, source.body);
			if (!(await ports.backup.trusted.verifies(key, message, source.data.seal))) continue;
			reviews.push({ path: seal.path, sha256, id: seal.id });
		}
		reviews.sort((a, b) => compare(a.path, b.path));

		const record = await ports.backup.trusted.read(keyId);
		const listed = record?.projects.find((each) => each.uid === uid);
		const same =
			listed !== undefined &&
			listed.reviews.length === reviews.length &&
			listed.reviews.every(
				(each, i) => each.path === reviews[i]?.path && each.sha256 === reviews[i]?.sha256,
			);
		if (same) return answer("already_trusted", reviews);
		if (input.mode === "apply" && reviews.length > 0) {
			await ports.backup.trusted.trust(key, keyId, {
				uid,
				trusted_at: wholeSeconds(ports.clock.now()),
				trusted_by: input.actor,
				backup_created_at: manifest.created_at,
				reviews: reviews.map(({ path, sha256 }) => ({ path, sha256 })),
			});
			ports.backup.restoreStep?.("key");
		}
		return answer("trusted", reviews);
	});
}

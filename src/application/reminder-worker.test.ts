import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFriendshipService } from "./friendship";
import { createMemberAuthService } from "./member-auth";
import { createOccasionService, createOccasionUnfriendCleanupHook } from "./occasion";
import type { EmailMessage, EmailSender } from "./ports";
import {
  runReminderTick,
  startReminderWorkerLoop,
  type ReminderTickSummary,
} from "./reminder-worker";
import type { MemberId } from "../domain/member";
import {
  createRsvpSigningSecret,
  verifyRsvpToken,
  type RsvpSigningSecret,
} from "../infrastructure/security/rsvp-token";
import { err, ok } from "../shared/result";
import {
  createMilliseconds,
  createUtcTimestamp,
  type Milliseconds,
  type UtcTimestamp,
} from "../shared/time";
import { createTestDatabase, type TestDatabase } from "../testing/db-harness";
import { createFakeClock, createFakeEmailSender } from "../testing/fakes";

const APP_BASE_URL = "https://alaala.example.com";

function mustTimestamp(raw: string): UtcTimestamp {
  const parsed = createUtcTimestamp(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test timestamp: ${raw}`);
  }
  return parsed.value;
}

function mustSecret(raw: string): RsvpSigningSecret {
  const parsed = createRsvpSigningSecret(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test signing secret: ${parsed.error}`);
  }
  return parsed.value;
}

function mustMs(value: number): Milliseconds {
  const parsed = createMilliseconds(value);
  if (!parsed.ok) {
    throw new Error(`Invalid test milliseconds: ${String(value)}`);
  }
  return parsed.value;
}

const TEST_SIGNING_SECRET = mustSecret("alaala-reminder-worker-test-secret-0123456789");

function extractVerificationToken(email: EmailMessage): string {
  const match = /\/verify-email\?token=([^\s"<]+)/.exec(email.text);
  const raw = match?.[1];
  if (raw === undefined) {
    throw new Error(`Verification token missing from email: ${email.text}`);
  }
  return decodeURIComponent(raw);
}

function extractRsvpToken(email: EmailMessage): string {
  const match = /https:\/\/alaala\.example\.com\/rsvp\?token=([A-Za-z0-9_.-]+)/.exec(email.text);
  const raw = match?.[1];
  if (raw === undefined) {
    throw new Error(`RSVP token link missing from email: ${email.text}`);
  }
  return decodeURIComponent(raw);
}

function createHarness(testDb: TestDatabase, initialNow: string) {
  const clock = createFakeClock(mustTimestamp(initialNow));
  const emailSender = createFakeEmailSender();
  const authService = createMemberAuthService({
    db: testDb.client,
    clock,
    emailSender,
    appBaseUrl: APP_BASE_URL,
  });
  const friendshipService = createFriendshipService({
    db: testDb.client,
    clock,
    onUnfriendCleanup: [createOccasionUnfriendCleanupHook({ clock })],
  });
  const occasionService = createOccasionService({
    db: testDb.client,
    clock,
  });

  async function signupMember(input: {
    readonly email: string;
    readonly handle: string;
    readonly displayName: string;
    readonly birthdate?: string;
    readonly timezone?: string;
    readonly verify?: boolean;
  }) {
    const beforeCount = emailSender.sent.length;
    const signup = await authService.signup({
      email: input.email,
      password: "super-secure-password",
      handle: input.handle,
      displayName: input.displayName,
      birthdate: input.birthdate ?? "1995-08-20",
      timezone: input.timezone ?? "America/New_York",
    });
    if (!signup.ok) {
      throw new Error(`Signup failed for ${input.handle}: ${JSON.stringify(signup.error)}`);
    }

    const verificationEmail = emailSender.sent[beforeCount];
    if (verificationEmail === undefined) {
      throw new Error(`Missing verification email for ${input.handle}`);
    }
    const token = extractVerificationToken(verificationEmail);

    if (input.verify === true) {
      const verified = await authService.verifyEmailByToken(token);
      if (!verified.ok) {
        throw new Error(`Verify failed for ${input.handle}: ${JSON.stringify(verified.error)}`);
      }
      return { member: verified.value, verificationToken: token };
    }

    return { member: signup.value.member, verificationToken: token };
  }

  async function makeFriends(
    requesterId: MemberId,
    targetHandle: string,
    recipientId: MemberId,
  ): Promise<string> {
    const req = await friendshipService.sendRequestByHandle(requesterId, targetHandle);
    if (!req.ok) {
      throw new Error(`Friend request failed: ${JSON.stringify(req.error)}`);
    }
    const acc = await friendshipService.acceptRequest(recipientId, req.value.friendship.id);
    if (!acc.ok) {
      throw new Error(`Friend accept failed: ${JSON.stringify(acc.error)}`);
    }
    return acc.value.friendship.id;
  }

  return {
    clock,
    emailSender,
    authService,
    friendshipService,
    occasionService,
    signupMember,
    makeFriends,
    tick: (customEmailSender?: EmailSender) =>
      runReminderTick({
        db: testDb.client,
        clock,
        emailSender: customEmailSender ?? emailSender,
        appBaseUrl: APP_BASE_URL,
        rsvpSigningSecret: TEST_SIGNING_SECRET,
      }),
  };
}

describe("runReminderTick & startReminderWorkerLoop (PostgreSQL)", () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });

  afterAll(async () => {
    await testDb.teardown();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  it("enforces Verified-email gating for host and recipients, Active-only gating, host-timezone 9:00 AM dispatch, and embeds Occasion details, links, and signed RSVP link", async () => {
    const harness = createHarness(testDb, "2026-06-08T10:00:00.000Z");

    const host = await harness.signupMember({
      email: "host@example.com",
      handle: "host_alice",
      displayName: "Alice & Co",
      timezone: "America/New_York",
      verify: false,
    });
    const verifiedFriend = await harness.signupMember({
      email: "bob@example.com",
      handle: "friend_bob",
      displayName: "Bob <Guest>",
      verify: true,
    });
    const unverifiedFriend = await harness.signupMember({
      email: "carol@example.com",
      handle: "friend_carol",
      displayName: "Carol",
      verify: false,
    });

    await harness.makeFriends(host.member.id, "friend_bob", verifiedFriend.member.id);
    await harness.makeFriends(host.member.id, "friend_carol", unverifiedFriend.member.id);

    const activeOccasion = await harness.occasionService.createOccasion(host.member.id, {
      title: "Summer <Dinner> & Games",
      message: "Bring snacks!\nSee you at 7pm.",
      recurrence: "one_off",
      date: "2026-06-15",
      localTime: "19:00",
      leadDays: 7,
      audience: { kind: "all_friends" },
      links: {
        facebookUrl: "https://facebook.com/events/123",
        websiteUrl: "https://example.com/dinner",
        googleMapsUrl: "https://maps.google.com/?q=central+park",
        externalSignupUrl: "https://rsvp-external.example.com/potluck",
      },
    });
    expect(activeOccasion.ok).toBe(true);
    if (!activeOccasion.ok) return;

    const pausedAnnual = await harness.occasionService.createOccasion(host.member.id, {
      title: "Paused Annual Picnic",
      recurrence: "annual",
      date: "2026-06-10",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    expect(pausedAnnual.ok).toBe(true);
    if (!pausedAnnual.ok) return;
    await harness.occasionService.pauseOccasion(host.member.id, pausedAnnual.value.occasion.id);

    const cancelledOneOff = await harness.occasionService.createOccasion(host.member.id, {
      title: "Cancelled Brunch",
      recurrence: "one_off",
      date: "2026-06-10",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    expect(cancelledOneOff.ok).toBe(true);
    if (!cancelledOneOff.ok) return;
    await harness.occasionService.cancelOccasion(host.member.id, cancelledOneOff.value.occasion.id);

    const pastOneOff = await harness.occasionService.createOccasion(host.member.id, {
      title: "Past Gala",
      recurrence: "one_off",
      date: "2026-05-20",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    expect(pastOneOff.ok).toBe(true);

    harness.emailSender.clear();

    // At 9:00 AM EDT on 2026-06-08 (13:00Z), host is still Unverified -> only verified Bob's default Birthday is checked, 0 due
    harness.clock.set(mustTimestamp("2026-06-08T13:00:00.000Z"));
    const unverifiedHostTick = await harness.tick();
    expect(unverifiedHostTick).toEqual({
      evaluatedAt: "2026-06-08T13:00:00.000Z",
      activeOccasionsChecked: 1,
      dueOccasions: 0,
      sent: 0,
      failed: 0,
      skippedAlreadyDispatched: 0,
    });
    expect(harness.emailSender.sent).toHaveLength(0);

    // Verify host at 12:59:59Z on 2026-06-08 (1 second before 9:00 AM EDT) -> still scheduled, 0 sent
    harness.clock.set(mustTimestamp("2026-06-08T12:59:59.000Z"));
    const verifyHost = await harness.authService.verifyEmailByToken(host.verificationToken);
    expect(verifyHost.ok).toBe(true);

    const beforeNineAmTick = await harness.tick();
    expect(beforeNineAmTick.sent).toBe(0);
    expect(beforeNineAmTick.dueOccasions).toBe(0);
    expect(harness.emailSender.sent).toHaveLength(0);

    // Advance to exact 9:00 AM EDT (2026-06-08T13:00:00.000Z) -> only Verified Bob receives email
    harness.clock.set(mustTimestamp("2026-06-08T13:00:00.000Z"));
    const dueTick = await harness.tick();
    expect(dueTick).toEqual({
      evaluatedAt: "2026-06-08T13:00:00.000Z",
      activeOccasionsChecked: 4, // Bob's Birthday + Alice's Birthday + activeOccasion + pastOneOff
      dueOccasions: 1,
      sent: 1,
      failed: 0,
      skippedAlreadyDispatched: 0,
    });

    expect(harness.emailSender.sent).toHaveLength(1);
    const bobEmail = harness.emailSender.sent[0];
    expect(bobEmail).toBeDefined();
    if (bobEmail === undefined) return;

    expect(bobEmail.to).toBe("bob@example.com");
    expect(bobEmail.subject).toContain("Summer <Dinner> & Games");
    expect(bobEmail.text).toContain("Alice & Co");
    expect(bobEmail.text).toContain("@host_alice");
    expect(bobEmail.text).toContain("2026-06-15");
    expect(bobEmail.text).toContain("19:00");
    expect(bobEmail.text).toContain("America/New_York");
    expect(bobEmail.text).toContain("Bring snacks!");
    expect(bobEmail.text).toContain("https://facebook.com/events/123");
    expect(bobEmail.text).toContain("https://example.com/dinner");
    expect(bobEmail.text).toContain("https://maps.google.com/?q=central+park");
    expect(bobEmail.text).toContain("https://rsvp-external.example.com/potluck");

    expect(bobEmail.html).toBeDefined();
    expect(bobEmail.html).toContain("Summer &lt;Dinner&gt; &amp; Games");
    expect(bobEmail.html).toContain("Bob &lt;Guest&gt;");
    expect(bobEmail.html).toContain("Alice &amp; Co");

    const signedToken = extractRsvpToken(bobEmail);
    const verifiedToken = verifyRsvpToken(signedToken, TEST_SIGNING_SECRET);
    expect(verifiedToken).toEqual({
      ok: true,
      value: {
        occasionId: activeOccasion.value.occasion.id,
        occurrenceYear: 2026,
        memberId: verifiedFriend.member.id,
      },
    });

    // Carol verifies her email later while the Occasion is still upcoming -> next tick emails ONLY Carol
    harness.clock.set(mustTimestamp("2026-06-08T15:00:00.000Z"));
    const verifyCarol = await harness.authService.verifyEmailByToken(
      unverifiedFriend.verificationToken,
    );
    expect(verifyCarol.ok).toBe(true);

    const carolTick = await harness.tick();
    expect(carolTick.sent).toBe(1);
    expect(carolTick.skippedAlreadyDispatched).toBe(1);
    expect(harness.emailSender.sent).toHaveLength(2);
    expect(harness.emailSender.sent[1]?.to).toBe("carol@example.com");
  });

  it("triggers immediate delivery for future Occasions created inside their lead window and dynamically resolves AllFriends", async () => {
    const harness = createHarness(testDb, "2026-06-12T14:00:00.000Z");

    const host = await harness.signupMember({
      email: "host@example.com",
      handle: "host_user",
      displayName: "Host",
      timezone: "UTC",
      verify: true,
    });
    const friend1 = await harness.signupMember({
      email: "f1@example.com",
      handle: "friend_one",
      displayName: "Friend One",
      verify: true,
    });
    const friend2 = await harness.signupMember({
      email: "f2@example.com",
      handle: "friend_two",
      displayName: "Friend Two",
      verify: true,
    });

    await harness.makeFriends(host.member.id, "friend_one", friend1.member.id);

    // Occasion in 3 days with leadDays = 7 -> already inside lead window
    const created = await harness.occasionService.createOccasion(host.member.id, {
      title: "Last-Minute Game Night",
      recurrence: "one_off",
      date: "2026-06-15",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    expect(created.ok).toBe(true);
    harness.emailSender.clear();

    const firstTick = await harness.tick();
    expect(firstTick.sent).toBe(1);
    expect(harness.emailSender.sent.map((m) => m.to)).toEqual(["f1@example.com"]);

    // Friend Two becomes an accepted friend later the same day -> next tick emails ONLY Friend Two
    harness.clock.set(mustTimestamp("2026-06-12T18:00:00.000Z"));
    await harness.makeFriends(host.member.id, "friend_two", friend2.member.id);

    const secondTick = await harness.tick();
    expect(secondTick.sent).toBe(1);
    expect(secondTick.skippedAlreadyDispatched).toBe(1);
    expect(harness.emailSender.sent.map((m) => m.to)).toEqual(["f1@example.com", "f2@example.com"]);
  });

  it("prevents duplicate emails under concurrent ticks and post-send edits while notifying newly added SelectedFriends", async () => {
    const harness = createHarness(testDb, "2026-06-10T10:00:00.000Z");

    const host = await harness.signupMember({
      email: "host@example.com",
      handle: "host_edit",
      displayName: "Host Edit",
      timezone: "UTC",
      verify: true,
    });
    const friendA = await harness.signupMember({
      email: "a@example.com",
      handle: "friend_a",
      displayName: "Friend A",
      verify: true,
    });
    const friendB = await harness.signupMember({
      email: "b@example.com",
      handle: "friend_b",
      displayName: "Friend B",
      verify: true,
    });
    const friendC = await harness.signupMember({
      email: "c@example.com",
      handle: "friend_c",
      displayName: "Friend C",
      verify: true,
    });

    await harness.makeFriends(host.member.id, "friend_a", friendA.member.id);
    await harness.makeFriends(host.member.id, "friend_b", friendB.member.id);
    await harness.makeFriends(host.member.id, "friend_c", friendC.member.id);

    const created = await harness.occasionService.createOccasion(host.member.id, {
      title: "Original Dinner",
      recurrence: "one_off",
      date: "2026-06-15",
      leadDays: 7,
      audience: { kind: "selected_friends", inviteeIds: [friendA.member.id, friendB.member.id] },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    harness.emailSender.clear();

    // Fire 3 concurrent ticks from cold start -> A and B each get strictly 1 email
    const coldConcurrent = await Promise.all([harness.tick(), harness.tick(), harness.tick()]);
    const totalColdSent = coldConcurrent.reduce((sum, item) => sum + item.sent, 0);
    expect(totalColdSent).toBe(2);
    expect(harness.emailSender.sent.map((m) => m.to).sort()).toEqual([
      "a@example.com",
      "b@example.com",
    ]);

    // Host edits title/message AND adds Friend C -> A & B must NOT be re-emailed, only C gets updated email
    const updated = await harness.occasionService.updateOccasion(
      host.member.id,
      created.value.occasion.id,
      {
        title: "Updated Rooftop Dinner",
        message: "Moved to rooftop!",
        audience: {
          kind: "selected_friends",
          inviteeIds: [friendA.member.id, friendB.member.id, friendC.member.id],
        },
      },
    );
    expect(updated.ok).toBe(true);

    const editConcurrent = await Promise.all([harness.tick(), harness.tick(), harness.tick()]);
    const totalEditSent = editConcurrent.reduce((sum, item) => sum + item.sent, 0);
    expect(totalEditSent).toBe(1);
    expect(harness.emailSender.sent).toHaveLength(3);

    const friendCEmail = harness.emailSender.sent[2];
    expect(friendCEmail?.to).toBe("c@example.com");
    expect(friendCEmail?.subject).toContain("Updated Rooftop Dinner");
    expect(friendCEmail?.text).toContain("Moved to rooftop!");
  });

  it("dispatches Feb 29 annual Birthday on Feb 28 in non-leap year 2026 and Feb 29 in leap year 2028", async () => {
    const harness = createHarness(testDb, "2026-02-01T00:00:00.000Z");

    const host = await harness.signupMember({
      email: "leap@example.com",
      handle: "leap_host",
      displayName: "Leap Host",
      birthdate: "1996-02-29",
      timezone: "UTC",
      verify: true,
    });
    const friend = await harness.signupMember({
      email: "pal@example.com",
      handle: "leap_pal",
      displayName: "Leap Pal",
      verify: true,
    });

    await harness.makeFriends(host.member.id, "leap_pal", friend.member.id);
    harness.emailSender.clear();

    // Non-leap year 2026: Feb 28 - 7 days = Feb 21 09:00 UTC
    harness.clock.set(mustTimestamp("2026-02-21T09:00:00.000Z"));
    const tick2026 = await harness.tick();
    expect(tick2026.sent).toBe(1);
    const email2026 = harness.emailSender.sent[0];
    expect(email2026?.text).toContain("2026-02-28");
    const token2026 =
      email2026 !== undefined
        ? verifyRsvpToken(extractRsvpToken(email2026), TEST_SIGNING_SECRET)
        : undefined;
    expect(token2026?.ok).toBe(true);
    if (token2026?.ok === true) {
      expect(token2026.value.occurrenceYear).toBe(2026);
    }

    // Re-running in 2026 does not re-send
    const repeat2026 = await harness.tick();
    expect(repeat2026.sent).toBe(0);

    // Leap year 2028: Feb 29 - 7 days = Feb 22 09:00 UTC
    harness.clock.set(mustTimestamp("2028-02-22T09:00:00.000Z"));
    const tick2028 = await harness.tick();
    expect(tick2028.sent).toBe(1);
    const email2028 = harness.emailSender.sent[1];
    expect(email2028?.text).toContain("2028-02-29");
    const token2028 =
      email2028 !== undefined
        ? verifyRsvpToken(extractRsvpToken(email2028), TEST_SIGNING_SECRET)
        : undefined;
    expect(token2028?.ok).toBe(true);
    if (token2028?.ok === true) {
      expect(token2028.value.occurrenceYear).toBe(2028);
    }
  });

  it("isolates individual email send failures, marks failed dispatches at-most-once, and still delivers to other recipients", async () => {
    const harness = createHarness(testDb, "2026-06-10T10:00:00.000Z");

    const host = await harness.signupMember({
      email: "host@example.com",
      handle: "host_fail",
      displayName: "Host Fail",
      timezone: "UTC",
      verify: true,
    });
    const failingFriend = await harness.signupMember({
      email: "bounce@example.com",
      handle: "friend_bounce",
      displayName: "Bounce",
      verify: true,
    });
    const healthyFriend = await harness.signupMember({
      email: "ok@example.com",
      handle: "friend_ok",
      displayName: "Healthy",
      verify: true,
    });

    await harness.makeFriends(host.member.id, "friend_bounce", failingFriend.member.id);
    await harness.makeFriends(host.member.id, "friend_ok", healthyFriend.member.id);

    const created = await harness.occasionService.createOccasion(host.member.id, {
      title: "Partial Failure Test",
      recurrence: "one_off",
      date: "2026-06-15",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    expect(created.ok).toBe(true);

    const delivered: EmailMessage[] = [];
    const flakySender: EmailSender = {
      send(message) {
        if (message.to === "bounce@example.com") {
          return Promise.resolve(
            err({ kind: "EMAIL_DELIVERY_FAILED", message: "550 mailbox unavailable" }),
          );
        }
        delivered.push(message);
        return Promise.resolve(ok(undefined));
      },
    };

    const firstTick = await harness.tick(flakySender);
    expect(firstTick.sent).toBe(1);
    expect(firstTick.failed).toBe(1);
    expect(delivered.map((m) => m.to)).toEqual(["ok@example.com"]);

    // Subsequent tick must not re-send to either failed or sent recipients
    const secondTick = await harness.tick(flakySender);
    expect(secondTick.sent).toBe(0);
    expect(secondTick.failed).toBe(0);
    expect(secondTick.skippedAlreadyDispatched).toBe(2);
  });

  it("drains an in-flight tick cleanly on stop() without overlapping executions", async () => {
    const harness = createHarness(testDb, "2026-06-10T10:00:00.000Z");

    const host = await harness.signupMember({
      email: "host@example.com",
      handle: "host_loop",
      displayName: "Host Loop",
      timezone: "UTC",
      verify: true,
    });
    const friend = await harness.signupMember({
      email: "friend@example.com",
      handle: "friend_loop",
      displayName: "Friend Loop",
      verify: true,
    });
    await harness.makeFriends(host.member.id, "friend_loop", friend.member.id);
    await harness.occasionService.createOccasion(host.member.id, {
      title: "Loop Test",
      recurrence: "one_off",
      date: "2026-06-15",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });

    let releaseSend: (() => void) | undefined;
    let sendStartedResolve: (() => void) | undefined;
    const sendStarted = new Promise<void>((resolve) => {
      sendStartedResolve = resolve;
    });
    const sentMessages: EmailMessage[] = [];

    const slowSender: EmailSender = {
      async send(message) {
        sendStartedResolve?.();
        await new Promise<void>((resolve) => {
          releaseSend = resolve;
        });
        sentMessages.push(message);
        return ok(undefined);
      },
    };

    const summaries: ReminderTickSummary[] = [];
    const errors: unknown[] = [];

    const loop = startReminderWorkerLoop({
      db: testDb.client,
      clock: harness.clock,
      emailSender: slowSender,
      appBaseUrl: APP_BASE_URL,
      rsvpSigningSecret: TEST_SIGNING_SECRET,
      pollIntervalMs: mustMs(15),
      onTickComplete: (summary) => {
        summaries.push(summary);
      },
      onTickError: (error) => {
        errors.push(error);
      },
    });

    await sendStarted;
    let stopResolved = false;
    const stopPromise = loop.stop().then(() => {
      stopResolved = true;
    });

    // While send is still blocked, stop() must wait for the in-flight tick to drain
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 40);
    });
    expect(stopResolved).toBe(false);

    releaseSend?.();
    await stopPromise;

    expect(stopResolved).toBe(true);
    expect(errors).toEqual([]);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.sent).toBe(1);
    expect(sentMessages).toHaveLength(1);

    // Calling stop() again is idempotent
    await loop.stop();
  });

  it("excludes unfriended Members for both AllFriends and SelectedFriends and skips unverified SelectedFriends invitees", async () => {
    const harness = createHarness(testDb, "2026-06-10T10:00:00.000Z");

    const host = await harness.signupMember({
      email: "host@example.com",
      handle: "host_unfriend",
      displayName: "Host Unfriend",
      timezone: "UTC",
      verify: true,
    });
    const keptFriend = await harness.signupMember({
      email: "kept@example.com",
      handle: "kept_friend",
      displayName: "Kept Friend",
      verify: true,
    });
    const unfriendedMember = await harness.signupMember({
      email: "former@example.com",
      handle: "former_friend",
      displayName: "Former Friend",
      verify: true,
    });
    const unverifiedInvitee = await harness.signupMember({
      email: "unverified@example.com",
      handle: "unverified_invitee",
      displayName: "Unverified Invitee",
      verify: false,
    });

    await harness.makeFriends(host.member.id, "kept_friend", keptFriend.member.id);
    const formerFriendshipId = await harness.makeFriends(
      host.member.id,
      "former_friend",
      unfriendedMember.member.id,
    );
    await harness.makeFriends(host.member.id, "unverified_invitee", unverifiedInvitee.member.id);

    const allFriendsOccasion = await harness.occasionService.createOccasion(host.member.id, {
      title: "Open House",
      recurrence: "one_off",
      date: "2026-06-15",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    expect(allFriendsOccasion.ok).toBe(true);

    const selectedOccasion = await harness.occasionService.createOccasion(host.member.id, {
      title: "Small Dinner",
      recurrence: "one_off",
      date: "2026-06-15",
      leadDays: 7,
      audience: {
        kind: "selected_friends",
        inviteeIds: [unfriendedMember.member.id, unverifiedInvitee.member.id],
      },
    });
    expect(selectedOccasion.ok).toBe(true);

    const unfriendResult = await harness.friendshipService.unfriend(
      host.member.id,
      formerFriendshipId,
    );
    expect(unfriendResult.ok).toBe(true);

    harness.emailSender.clear();
    const summary = await harness.tick();
    expect(summary.sent).toBe(1);
    expect(harness.emailSender.sent.map((m) => m.to)).toEqual(["kept@example.com"]);
  });

  it("re-evaluates schedule inside claimDispatchInTx so a mid-tick postponement halts remaining dispatches", async () => {
    const harness = createHarness(testDb, "2026-06-10T10:00:00.000Z");

    const host = await harness.signupMember({
      email: "host@example.com",
      handle: "host_race",
      displayName: "Host Race",
      timezone: "UTC",
      verify: true,
    });
    const friend1 = await harness.signupMember({
      email: "first@example.com",
      handle: "race_first",
      displayName: "First",
      verify: true,
    });
    const friend2 = await harness.signupMember({
      email: "second@example.com",
      handle: "race_second",
      displayName: "Second",
      verify: true,
    });

    await harness.makeFriends(host.member.id, "race_first", friend1.member.id);
    await harness.makeFriends(host.member.id, "race_second", friend2.member.id);

    const created = await harness.occasionService.createOccasion(host.member.id, {
      title: "Postponed Mid-Tick",
      recurrence: "one_off",
      date: "2026-06-15",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const delivered: EmailMessage[] = [];
    const postponingSender: EmailSender = {
      async send(message) {
        delivered.push(message);
        if (delivered.length === 1) {
          // Host postpones the Occasion well outside its lead window while the first email is in flight
          const postponed = await harness.occasionService.updateOccasion(
            host.member.id,
            created.value.occasion.id,
            { date: "2026-09-20" },
          );
          expect(postponed.ok).toBe(true);
        }
        return ok(undefined);
      },
    };

    const summary = await harness.tick(postponingSender);
    expect(summary.sent).toBe(1);
    expect(delivered).toHaveLength(1);
  });
});

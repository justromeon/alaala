# Alaala

A friend-curated keepsake gallery and private occasion reminder app where each friend assigns a single image representing their bond.

## Language

**Member**:
A registered person on Alaala with a unique handle, display name, birthdate, timezone, and email verification state (`Unverified` or `Verified`). Only **Verified** **Members** can send or receive **Occasion Reminders**.
_Avoid_: User, account, profile owner

**Friendship**:
A mutual relationship between two **Members** moving through request states (`Pending`, `Accepted`, `Declined`, `Cancelled`). An `Accepted` **Friendship** allows each **Member** to assign one **Memory** to the other and invite each other to **Occasions**; unfriending deletes both **Memories** and removes each person from upcoming **Occasion** audiences.
_Avoid_: Connection, follow, link

**Memory**:
The single image (with an optional short caption) one **Member** assigns to an accepted **Friend** to represent their bond, attributed to its author and displayed on the recipient's **Gallery** unless hidden by the recipient.
_Avoid_: Photo, post, image, keepsake, picture

**Gallery**:
A **Member's** private collection of visible **Memories** assigned to them by their accepted **Friends**, viewable only by the **Member** and their accepted **Friends**.
_Avoid_: Feed, wall, album, profile page

**Occasion**:
A one-off or annually recurring scheduled calendar date (including a **Member's** editable, pausable default Birthday) created by a host **Member** with a message, optional external links, a reminder lead time in days, an audience (`AllFriends` or `SelectedFriends`), and a lifecycle state (`Active`, `Paused`, or `Cancelled`).
_Avoid_: Event, calendar item

**Occasion Reminder**:
An email notification dispatched to an invited **Friend** at 9:00 AM in the host's timezone on the **Occasion** date minus the configured lead days (or immediately if created inside that window for a future **Occasion**), carrying the **Occasion** details and a signed **Rsvp** link.
_Avoid_: Alert, ping, notification

**Rsvp**:
An invited **Friend's** attendance response (`Going` or `Not Going`) to an **Occasion**, changeable until the **Occasion** date via the confirmation link in their **Occasion Reminder**. Aggregate responses are visible only to the host **Member**.
_Avoid_: Attendance signing, confirmation, check-in

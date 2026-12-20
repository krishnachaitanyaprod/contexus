Reminders in this API (.NET, clean architecture) need four changes:

1. There is a delete-reminder command and handler but no route. Add
   `DELETE /users/{userId}/subscriptions/{subscriptionId}/reminders/{reminderId}`; it answers 204 on success
   and the usual problem response on an error.
2. A reminder must record the user it belongs to. `Reminder`'s constructor takes the user id as its first
   argument, `new Reminder(userId, subscriptionId, text, dateTime, id)`, exposes it as `UserId`, and it is
   stored. Asking for a reminder that belongs to another user gives a not-found error.
3. Dismissing a reminder that is already dismissed gives a conflict error. A dismissed reminder can still be
   fetched and shows as dismissed, and can still be deleted afterwards.
4. Deleting a reminder that was already deleted gives a not-found error. Deleting a reminder of a user whose
   subscription is cancelled gives a not-found error.

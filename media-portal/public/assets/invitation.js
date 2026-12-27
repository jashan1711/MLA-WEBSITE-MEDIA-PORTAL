const form = document.querySelector("#invite-form");
const error = document.querySelector("#invite-error");
const token = new URLSearchParams(window.location.search).get("token") || "";

if (token.length < 32 || token.length > 128) {
  error.textContent = "This invitation link is invalid or expired. Ask an administrator to send a new one.";
  error.hidden = false;
  form.querySelector('button[type="submit"]').disabled = true;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  error.hidden = true;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = "Creating account…";
  const values = new FormData(form);
  const password = String(values.get("password") || "");
  if (password !== values.get("confirm")) {
    error.textContent = "The passwords do not match.";
    error.hidden = false;
    submit.disabled = false;
    submit.textContent = "Create account";
    return;
  }
  try {
    const response = await fetch("/api/auth/accept-invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password, display_name: values.get("display_name") }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not accept invitation.");
    window.location.replace("/app");
  } catch (caught) {
    error.textContent = caught instanceof Error ? caught.message : "Could not accept invitation.";
    error.hidden = false;
    submit.disabled = false;
    submit.textContent = "Create account";
  }
});

const input = document.querySelector('#question-input');
const counter = document.querySelector('#char-count');
const form = document.querySelector('#question-form');
const success = document.querySelector('#success-message');
const matchCopy = document.querySelector('#match-copy');
const API_URL = window.PLENARIO_API_URL || 'http://localhost:3000';
const MAX_WORDS = 60;
const MAX_CHARS = 100;
let eventId = null;

fetch(`${API_URL}/api/events/slug/demo-conference`)
  .then((response) => response.ok ? response.json() : null)
  .then((data) => { eventId = data?.event?.id || null; })
  .catch(() => { eventId = null; });

input.addEventListener('input', () => {
  if (input.value.length > MAX_CHARS) input.value = input.value.slice(0, MAX_CHARS);
  const words = input.value.trim() ? input.value.trim().split(/\s+/) : [];
  if (words.length > MAX_WORDS) input.value = words.slice(0, MAX_WORDS).join(' ');
  const currentWords = input.value.trim() ? input.value.trim().split(/\s+/).length : 0;
  counter.textContent = `${input.value.length} / ${MAX_CHARS} caracteres`;
});

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function submitWithRetry(url, options, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, options);
      if (response.ok || response.status < 500 || attempt === attempts - 1) return response;
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) throw error;
    }
    await wait(400 * (attempt + 1));
  }
  throw lastError || new Error('No se pudo enviar la pregunta.');
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const question = input.value.trim();
  if (!question) return;
  if (question.length > MAX_CHARS || question.split(/\s+/).length > MAX_WORDS) return;

  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  submitButton.innerHTML = 'Enviando <span aria-hidden="true">…</span>';

  if (!eventId) {
    matchCopy.textContent = 'Inicia el backend para enviar preguntas al evento.';
    success.hidden = false;
    submitButton.disabled = false;
    submitButton.innerHTML = 'Enviar pregunta <span aria-hidden="true">↗</span>';
    return;
  }

  const idempotencyKey = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  submitWithRetry(`${API_URL}/api/events/${eventId}/questions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ text: question }),
  })
    .then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo enviar la pregunta.');
      success.hidden = false;
      matchCopy.textContent = data.message;
      input.value = '';
      counter.textContent = `0 / ${MAX_CHARS} caracteres`;
      success.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    })
    .catch((error) => { matchCopy.textContent = error.message; success.hidden = false; })
    .finally(() => {
      submitButton.disabled = false;
      submitButton.innerHTML = 'Enviar pregunta <span aria-hidden="true">↗</span>';
    });
});

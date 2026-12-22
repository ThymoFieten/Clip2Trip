// Groq free tier: max audio file size 25 MB (dev tier 100 MB).
// Source: https://console.groq.com/docs/speech-to-text
const MAX_BYTES = 25 * 1024 * 1024;
const URL = "https://api.groq.com/openai/v1/audio/transcriptions";

export async function transcribe(audio: Buffer, filename = "audio.mp3"): Promise<string | null> {
  const key = process.env.GROQ_API_KEY;
  if (!key) return null;
  try {
    if (audio.length > MAX_BYTES) {
      console.warn(`groq: audio too large (${audio.length} bytes), skipping`);
      return null;
    }
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(audio)]), filename);
    form.append("model", "whisper-large-v3-turbo");
    form.append("response_format", "json");
    const res = await fetch(URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      console.warn(`groq: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return null;
    }
    const data = (await res.json()) as { text?: string };
    const text = (data.text ?? "").trim();
    return text || null;
  } catch (err) {
    console.warn("groq: transcription failed", err);
    return null;
  }
}

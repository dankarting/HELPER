# HELPER live voice. LiveKit Agents owns the room, the turn detector and barge-in.
# ElevenLabs Scribe hears Hebrew (Groq Whisper is fallback; Groq is currently blocked). Phone speech is Fish Audio when LIVE_TTS_PROVIDER=fish, else Edge-TTS unless TTS_PROVIDER=elevenlabs. WhatsApp voice notes still follow TTS_PROVIDER.
# Every reply is a normal HELPER turn: same tools, same WhatsApp approval for send / pay / call / delete.
# A phone call (LiveKit Cloud number) lands in the same agent. Only the owner's number gets HELPER.
import asyncio
import base64
import os
import random
import re

import aiohttp
from livekit import agents, rtc
from livekit.agents import Agent, AgentServer, AgentSession, JobProcess, function_tool, inference, llm, tts, utils
from livekit.agents.types import DEFAULT_API_CONNECT_OPTIONS
from livekit.plugins import groq, silero

# Imported here, on the main process at start, not inside the call: importing it when a call starts blocked the
# event loop for the first seconds of the call (4 Dec 2026 voice-agent log), which is dead air for the caller.
try:
    from livekit.plugins import elevenlabs
except ImportError:  # pragma: no cover - the image installs it
    elevenlabs = None
# Gemini Live for phone calls (LIVE_VOICE_MODE=realtime with a google/ model): imported at start for the same reason.
try:
    from livekit.plugins import google as google_live
    from livekit.plugins.google.realtime import realtime_api as _gemini_rt

    # The plugin (1.8.10) sends the greeting as a model turn plus a "." user turn to models it does not know.
    # Newer Live models answer that "." with an empty turn: the first phone call (23 Dec 2026) stayed silent and
    # fell back to the pipeline. gemini-live-* gets the greeting as a plain user turn, as Discord calls send it.
    if "gemini-live-" not in _gemini_rt.MODELS_WITHOUT_REPLY_PLACEHOLDER:
        _gemini_rt.MODELS_WITHOUT_REPLY_PLACEHOLDER = (*_gemini_rt.MODELS_WITHOUT_REPLY_PLACEHOLDER, "gemini-live-")
except ImportError:  # pragma: no cover - the image installs it
    google_live = None

from edge_pcm import choose_voice, iter_pcm, pcm_frames, tts_provider
from speak_text import speakable
from fish_pcm import fish_configured, iter_fish_pcm, live_tts_provider

HELPER = os.environ.get("HELPER_URL", "http://helper:3210").rstrip("/")
SECRET = os.environ.get("LIVEKIT_API_SECRET", "")
# Empty = joins every new room (the docker server). A name = joins only when dispatched (Cloud phone numbers).
AGENT_NAME = os.environ.get("LIVE_VOICE_AGENT_NAME", "").strip()


def _seconds(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, "") or default))
    except ValueError:
        return default


# pipeline = Groq hears, HELPER's server thinks, a TTS speaks (old behavior).
# realtime = a fast speech-to-speech model talks as HELPER and asks the server whenever there is real work.
MODE = os.environ.get("LIVE_VOICE_MODE", "pipeline").strip().lower()
REALTIME_MODEL = os.environ.get("LIVE_VOICE_REALTIME_MODEL", "").strip() or "openai/gpt-realtime-2.1-mini"
REALTIME_VOICE = os.environ.get("LIVE_VOICE_REALTIME_VOICE", "").strip()
# A model name starting with google/ (google/gemini-live-1) talks straight to Gemini Live with GEMINI_API_KEY, the
# same key and model Discord calls already use. Any other name goes through LiveKit Inference with the project keys.
REALTIME_LANGUAGE = os.environ.get("LIVE_VOICE_REALTIME_LANGUAGE", "").strip() or "he-IL"

# When HELPER takes longer than this, a short "רגע" goes out so the line is not silent. 0 = never.
FILLER_AFTER = _seconds("LIVE_VOICE_FILLER_AFTER", 1.2)
FILLERS = ("רגע.", "שנייה.", "רגע, בודקת.", "אוקיי, רגע.", "שנייה, מסתכלת.")
# A second, different line if it still runs after this long, so a slow turn does not sound like a dropped call.
FILLER_AGAIN = _seconds("LIVE_VOICE_FILLER_AGAIN", 7)
STILL_WORKING = ("עוד רגע, אני על זה.", "כמעט, עוד שנייה.", "עדיין בודקת, רגע.")
# After this many seconds the server stops holding the call: the caller hears one line and the answer comes on
# WhatsApp (index.js liveTurn handoffAfter). 0 = wait for the answer however long it takes (old behavior).
HANDOFF_AFTER = _seconds("LIVE_VOICE_HANDOFF_AFTER", 20)
# Realtime mode on a plan without the model (LiveKit free tier) connects and then never speaks. If the agent has not
# started speaking this long after the greeting was asked for, the call switches to the pipeline in the same room.
# Gemini Live opens its own websocket first (Discord calls: a few seconds), so it gets longer before the fallback.
REALTIME_SILENT_AFTER = _seconds(
    "LIVE_VOICE_REALTIME_SILENT_AFTER",
    12 if os.environ.get("LIVE_VOICE_REALTIME_MODEL", "").strip().lower().startswith("google/") else 6,
)
# Sentences are spoken as soon as each is ready, not after the whole reply.
SENTENCE_END = re.compile(r"(?<=[.!?…:;])\s+|\n+")


def transcripts_logged():
    # Off by default: the call's words stay out of stdout (docker logs). on = a short transcription check.
    return os.environ.get("LIVE_VOICE_LOG_TRANSCRIPTS", "").strip().lower() in {"on", "1", "true", "yes"}


def heard_line(transcript):
    text = str(transcript or "")
    if transcripts_logged():
        return f"heard: {text[:120]}"
    return f"heard: {len(text)} chars"


def stt_options(words=None):
    # words: his names from HELPER (/internal/live/words), so the call hears them as he says them. Without it,
    # the fixed defaults below.
    words = words if isinstance(words, dict) else {}
    terms = [str(t)[:50] for t in (words.get("terms") or []) if str(t).strip()][:30]
    prompt = str(words.get("prompt") or "").strip()[:220]
    # A model id with a provider prefix (deepgram/nova-3, assemblyai/universal-streaming-multilingual)
    # runs on LiveKit Inference with the project key pair: no extra key, streaming, built for phone audio.
    # Without a slash, ElevenLabs Scribe stays the default when a key is set.
    chosen = os.environ.get("LIVE_VOICE_STT_MODEL") or ""
    if "/" in chosen:
        print(f"STT: livekit {chosen}")
        return inference.STT(chosen, language="he")
    el_key = os.environ.get("ELEVENLABS_API_KEY") or os.environ.get("ELEVEN_API_KEY") or ""
    el_model = (
        os.environ.get("ELEVENLABS_STT_MODEL")
        or os.environ.get("LIVE_VOICE_STT_MODEL")
        or "scribe_v3_live"
    )
    # A leftover Groq Whisper id in LIVE_VOICE_STT_MODEL must not select Scribe.
    if el_key and elevenlabs is not None and not str(el_model).startswith("whisper"):
        print(f"STT: elevenlabs {el_model}")
        return elevenlabs.STT(
            api_key=el_key,
            model=el_model,
            language_code="he",
            tag_audio_events=False,
            # Proper-noun bias without Whisper-style prompt leakage.
            keyterms=keyterms_for(terms),
        )

    key = os.environ.get("GROQ_API_KEY") or os.environ.get("LIVE_VOICE_STT_KEY") or ""
    base = os.environ.get("LIVE_VOICE_STT_BASE_URL") or ""
    voice_base = os.environ.get("VOICE_BASE_URL") or ""
    if not key and os.environ.get("VOICE_API_KEY") and ("groq" in voice_base or os.environ.get("STT_MODEL")):
        key = os.environ["VOICE_API_KEY"]
        base = base or voice_base
    base = base or "https://api.groq.com/openai/v1"
    model = os.environ.get("STT_MODEL") or "whisper-large-v3-turbo"
    if not key:
        raise RuntimeError("missing ELEVENLABS_API_KEY (or GROQ_API_KEY / VOICE_API_KEY for Whisper)")
    os.environ["GROQ_API_KEY"] = key
    print(f"STT: groq {model}")
    return groq.STT(
        model=model,
        api_key=key,
        base_url=base,
        language="he",
        prompt=prompt or "היי הלפר, מה שלומך?",
    )


def latest_user(chat_ctx) -> str:
    for item in reversed(list(getattr(chat_ctx, "items", []) or [])):
        if getattr(item, "role", None) != "user":
            continue
        text = getattr(item, "text_content", None) or ""
        if str(text).strip():
            return str(text).strip()
    return ""


async def _post(path: str, payload: dict, timeout: int):
    headers = {"Authorization": f"Bearer {SECRET}"}
    client_timeout = aiohttp.ClientTimeout(total=timeout)
    async with aiohttp.ClientSession(timeout=client_timeout) as session:
        async with session.post(HELPER + path, json=payload, headers=headers) as res:
            kind = res.headers.get("Content-Type", "")
            if "json" in kind or res.status >= 400 and "audio" not in kind:
                try:
                    body = await res.json(content_type=None)
                except Exception:
                    body = {"error": (await res.text())[:300]}
                return res.status, kind, body
            return res.status, kind, await res.read()


def keyterms_for(terms):
    # The realtime keyterm list stays within ElevenLabs' limits: 100 terms, 1000 characters in all.
    out, total = [], 0
    for t in ["הלפר", "וובטופ", "נאור", *terms]:
        t = " ".join(str(t).split())[:50]
        if not t or t in out or total + len(t) > 900 or len(out) >= 40:
            continue
        out.append(t)
        total += len(t)
    return out


async def live_words():
    # Never holds up the call: two seconds, then the defaults.
    try:
        status, _kind, body = await _post("/internal/live/words", {"text": "words"}, 2)
        return body if status == 200 and isinstance(body, dict) else None
    except Exception:
        return None


async def ask_helper(text: str) -> str:
    try:
        payload = {"text": text[:4000]}
        if HANDOFF_AFTER > 0:
            payload["handoffAfter"] = HANDOFF_AFTER
        status, _kind, body = await _post("/internal/live/turn", payload, 300)
    except Exception:
        return "אין לי קשר לשרת כרגע."
    if status != 200 or not isinstance(body, dict):
        reason = body.get("error", "") if isinstance(body, dict) else ""
        print(f"ask_helper failed: HTTP {status} {str(reason)[:200]}")
        return "לא הצלחתי להשלים את זה עכשיו."
    return str(body.get("reply") or "").strip() or "אין לי תשובה."


async def caller_allowed(number: str) -> bool:
    # Fails closed: no answer from HELPER means the call is hung up.
    if not number:
        return False
    try:
        status, _kind, body = await _post("/internal/live/caller", {"text": number[:40]}, 10)
    except Exception:
        return False
    return status == 200 and isinstance(body, dict) and body.get("allowed") is True


def split_ready(buf: str):
    """Complete sentences in buf, and the unfinished rest."""
    parts = SENTENCE_END.split(buf)
    if len(parts) == 1:
        return [], buf
    return [p.strip() for p in parts[:-1] if p.strip()], parts[-1]


def filler_plan():
    """What to say while HELPER works: (line, seconds to wait before it). A first short beat, then one different
    "still on it" line. Never the same line twice, and nothing more: the server hands long work to WhatsApp."""
    plan = []
    if FILLER_AFTER > 0:
        plan.append((random.choice(FILLERS), FILLER_AFTER))
        if FILLER_AGAIN > FILLER_AFTER and (HANDOFF_AFTER <= 0 or FILLER_AGAIN < HANDOFF_AFTER):
            plan.append((random.choice(STILL_WORKING), FILLER_AGAIN - FILLER_AFTER))
    return plan


def _bg(coro):
    task = asyncio.ensure_future(coro)
    task.add_done_callback(lambda t: t.exception() if t.done() and not t.cancelled() else None)
    return task


async def helper_pcm(text: str, fallback: bool = False) -> bytes:
    # ElevenLabs audio, only when this process asked for it. Edge is synthesized here.
    payload = {"text": text[:1500], "fallback": True} if fallback else {"text": text[:1500]}
    try:
        status, _kind, body = await _post("/internal/live/tts", payload, 60)
    except Exception:
        return b""
    if status == 200 and isinstance(body, (bytes, bytearray)) and body:
        return bytes(body)
    return b""


async def post_face(text: str, pcm: bytes):
    # The talking face is off unless FACE_ENABLED=on. Cap the clip so the wav fits the face limit.
    raw = pcm[:1_800_000]
    if len(raw) % 2:
        raw = raw[:-1]
    if len(raw) < 2 or not SECRET:
        return
    try:
        await _post("/internal/live/face", {"text": text[:500], "pcm": base64.b64encode(raw).decode("ascii")}, 20)
    except Exception:
        pass


async def stream_frames(text: str):
    # Times, phone numbers, money and abbreviations in words, as in voice notes (speak_text.py).
    line = speakable(text)
    if not line:
        return
    voice, rate, _lang = choose_voice(line)
    if live_tts_provider() == "fish" and fish_configured():
        collected = bytearray()
        try:
            async for chunk in iter_fish_pcm(line):
                if not chunk:
                    continue
                collected.extend(chunk)
                for frame in pcm_frames(chunk):
                    yield frame
        except Exception as e:
            print(f"fish-audio failed: {e}")
        if collected:
            _bg(post_face(line, bytes(collected)))
            return
        pcm = await helper_pcm(line, fallback=True)
        if pcm:
            for frame in pcm_frames(pcm):
                yield frame
            return
        # Fish and ElevenLabs produced nothing; Edge is the last resort.
    elif tts_provider() == "elevenlabs":
        pcm = await helper_pcm(line, fallback=False)
        if pcm:
            for frame in pcm_frames(pcm):
                yield frame
            return
    collected = bytearray()
    try:
        async for chunk in iter_pcm(line, voice, rate):
            if not chunk:
                continue
            collected.extend(chunk)
            for frame in pcm_frames(chunk):
                yield frame
    except Exception as e:
        print(f"edge-tts failed: {e}")
    if collected:
        _bg(post_face(line, bytes(collected)))
        return
    # Edge produced nothing. ElevenLabs was already tried when it is the selected provider.
    if tts_provider() == "elevenlabs":
        return
    pcm = await helper_pcm(line, fallback=True)
    if pcm:
        for frame in pcm_frames(pcm):
            yield frame


async def speak_pcm(text: str) -> bytes:
    parts = []
    async for frame in stream_frames(text):
        parts.append(bytes(frame.data))
    return b"".join(parts)


class HelperTTS(tts.TTS):
    """Fish Audio, Edge-TTS, or ElevenLabs (backup), exposed as a LiveKit TTS.

    The session needs a TTS object for say() (the greeting) to work at all; the
    per-sentence parallel synthesis stays in HelperVoice.tts_node.
    """

    def __init__(self):
        super().__init__(
            capabilities=tts.TTSCapabilities(streaming=False),
            sample_rate=16000,
            num_channels=1,
        )

    def synthesize(self, text, *, conn_options=DEFAULT_API_CONNECT_OPTIONS):
        return _HelperChunks(tts=self, input_text=text, conn_options=conn_options)


class _HelperChunks(tts.ChunkedStream):
    async def _run(self, output_emitter):
        output_emitter.initialize(
            request_id=utils.shortuuid(),
            sample_rate=16000,
            num_channels=1,
            mime_type="audio/pcm",
        )
        async for frame in stream_frames(self.input_text):
            output_emitter.push(bytes(frame.data))
        output_emitter.flush()



class _HelperLLM(llm.LLM):
    """LiveKit 1.8 skips the reply pipeline when AgentSession has no LLM.

    HelperVoice.llm_node talks to HELPER for every turn. This object is only
    here so LiveKit will run that node after the caller finishes speaking.
    """

    def chat(self, *, chat_ctx, tools=None, conn_options=DEFAULT_API_CONNECT_OPTIONS, parallel_tool_calls=None, tool_choice=None, extra_kwargs=None):
        raise RuntimeError("HelperVoice.llm_node handles replies; this LLM should not be called")


class HelperVoice(Agent):
    def __init__(self, greeting: str = "היי, אני כאן."):
        super().__init__(
            instructions="את HELPER. התשובה המדוברת מגיעה מהשרת של HELPER, לא מכאן.",
            allow_interruptions=True,
        )
        self.greeting = greeting

    async def on_enter(self):
        await self.session.say(self.greeting, allow_interruptions=True)

    async def llm_node(self, chat_ctx, tools, model_settings):
        text = latest_user(chat_ctx)
        if not text:
            print("llm_node: empty user transcript; skipping")
            return
        print(f"heard {len(text)} chars")
        task = asyncio.ensure_future(ask_helper(text))
        try:
            for line, wait in filler_plan():
                done, _ = await asyncio.wait({task}, timeout=wait)
                if done:
                    break
                yield line + "\n"
            yield await task
        finally:
            # Barge-in or hang-up: the request closes, and HELPER drops the turn.
            if not task.done():
                task.cancel()

    async def tts_node(self, text, model_settings):
        # Each sentence starts as soon as it is complete. Two synthesize at once; playback stays in order.
        # Frames are yielded as ffmpeg decodes them, not after the whole sentence is done.
        gate = asyncio.Semaphore(2)
        jobs: asyncio.Queue = asyncio.Queue()
        tasks = []

        def synth(line: str):
            q: asyncio.Queue = asyncio.Queue()

            async def run():
                try:
                    async with gate:
                        async for frame in stream_frames(line):
                            await q.put(frame)
                except Exception as e:
                    await q.put(e)
                finally:
                    await q.put(None)

            tasks.append(asyncio.ensure_future(run()))
            return q

        async def read():
            buf = ""
            try:
                async for chunk in text:
                    buf += str(chunk)
                    ready, buf = split_ready(buf)
                    for line in ready:
                        await jobs.put(synth(line))
                if buf.strip():
                    await jobs.put(synth(buf.strip()))
            finally:
                await jobs.put(None)

        reader = asyncio.ensure_future(read())
        try:
            while True:
                job = await jobs.get()
                if job is None:
                    break
                while True:
                    item = await job.get()
                    if item is None:
                        break
                    if isinstance(item, Exception):
                        print(f"tts {item}")
                        break
                    yield item
        finally:
            reader.cancel()
            for task in tasks:
                task.cancel()
            while not jobs.empty():
                jobs.get_nowait()


REALTIME_INSTRUCTIONS = """You are HELPER, Naor's personal assistant, on a live phone call with him. You ARE Helper: never say you are a different assistant, a model, or that you "ask" someone else.
Speak Hebrew, in a warm natural spoken tone, like a person. One or two short sentences per turn. Never read lists, links or formatting aloud.
You have one tool, ask_helper. It is your real hands, memory and senses: calendar, mail, WhatsApp, reminders, memory, search, the web, the computer, the phone, the TV, shopping, and anything that changes the outside world.
Rules:
- Small talk, greetings, thanks and simple questions about this call: answer yourself, instantly.
- Anything else, every request for information about Naor's life or the world, and every action ("open Google", "remind me", "what do I have tomorrow"): call ask_helper with Naor's request in his own words, in Hebrew, with all the details he said. Do not answer these from your own knowledge.
- Speak in the first person as a woman (the voice is female): "בודקת", "עושה", "כיביתי". Before calling ask_helper, say one short phrase once ("רגע, בודקת" / "שנייה") so the line is not silent, and do not keep repeating it. Then say the result plainly in your own words.
- If the result says an action waits for approval in WhatsApp, tell him that in one sentence and wait.
- If he interrupts, stop and listen."""


class HelperRealtime(Agent):
    def __init__(self, greeting: str = "היי, כאן הלפר."):
        super().__init__(instructions=REALTIME_INSTRUCTIONS, allow_interruptions=True)
        self.greeting = greeting

    async def on_enter(self):
        self.session.generate_reply(instructions=f"Greet him in Hebrew in a few words, like: {self.greeting}")

    @function_tool
    async def ask_helper(self, request: str) -> str:
        """Do or look up anything real for Naor. Pass his request in Hebrew with every detail he gave."""
        return await ask_helper(request)


def gemini_key():
    return (os.environ.get("GEMINI_API_KEY", "") or os.environ.get("GOOGLE_API_KEY", "")).strip()


def realtime_plan(model: str = None, key: str = None, have_plugin: bool = None):
    """Which speech-to-speech engine a call uses: ("gemini", name), ("inference", name), or (None, reason)."""
    model = (REALTIME_MODEL if model is None else model).strip()
    if not model.lower().startswith("google/"):
        return "inference", model
    name = model.split("/", 1)[1].strip()
    if not name:
        return None, "no Gemini model name after google/"
    available = (google_live is not None) if have_plugin is None else have_plugin
    if not available:
        return None, "livekit-plugins-google is not installed"
    if not (gemini_key() if key is None else key):
        return None, "GEMINI_API_KEY is not set"
    return "gemini", name


def realtime_llm():
    engine, name = realtime_plan()
    if engine is None:
        raise RuntimeError(name)
    if engine == "gemini":
        # Gemini hears the caller's audio itself and answers in audio: no STT, no text step, no TTS.
        # Kore is a female preset (the instructions speak as a woman); the plugin's own default, Puck, is male.
        return google_live.realtime.RealtimeModel(
            model=name,
            api_key=gemini_key(),
            language=REALTIME_LANGUAGE,
            voice=REALTIME_VOICE or "Kore",
            instructions=REALTIME_INSTRUCTIONS,
            # google-genai 3.x opens Live on v1, which answers the websocket with HTTP 404 (first real call,
            # 23 Dec 2026). The Live service is on v1beta, the same URL Discord calls use (src/discord-sts.js).
            api_version=os.environ.get("LIVE_VOICE_REALTIME_API_VERSION", "").strip() or "v1beta",
        )
    # Authenticates with the LiveKit project key pair already used here: no separate model key.
    kwargs = {"voice": REALTIME_VOICE} if REALTIME_VOICE else {}
    return inference.RealtimeModel(name, **kwargs)


def prewarm(proc: JobProcess):
    proc.userdata["vad"] = silero.VAD.load(force_cpu=True)


server = AgentServer(
    num_idle_processes=1,
    setup_fnc=prewarm,
    initialize_process_timeout=60,
    port=8081,
)


@server.rtc_session(agent_name=AGENT_NAME)
async def helper_voice(ctx: agents.JobContext):
    await ctx.connect()
    greeting = "היי, אני כאן."
    caller = await ctx.wait_for_participant()
    if caller.kind == rtc.ParticipantKind.PARTICIPANT_KIND_SIP:
        number = caller.attributes.get("sip.phoneNumber", "")
        if not await caller_allowed(number):
            # Not the owner: hang up before any speech, STT or model call costs anything.
            print("phone call from a number that is not allowed; hanging up")
            await ctx.delete_room()
            return
        greeting = "היי, כאן הלפר."
    if MODE == "realtime":
        try:
            session = AgentSession(llm=realtime_llm(), allow_interruptions=True)
            print(f"call is speech-to-speech: {realtime_plan()[0]} {realtime_plan()[1]}")
            spoke = asyncio.Event()

            @session.on("agent_state_changed")
            def _state(ev):
                if str(getattr(ev, "new_state", "")) == "speaking":
                    spoke.set()

            await session.start(HelperRealtime(greeting), room=ctx.room, record=False)
            if REALTIME_SILENT_AFTER <= 0:
                return
            try:
                await asyncio.wait_for(spoke.wait(), timeout=REALTIME_SILENT_AFTER)
                return
            except asyncio.TimeoutError:
                print(f"realtime model silent for {REALTIME_SILENT_AFTER}s (plan without it?); switching this call to pipeline")
                try:
                    await session.aclose()
                except Exception as e:
                    print(f"realtime close: {e}")
        except Exception as e:
            print(f"realtime failed to start: {e}; using pipeline")
    words = await live_words()
    session = AgentSession(
        vad=ctx.proc.userdata["vad"],
        stt=stt_options(words),
        llm=_HelperLLM(),
        tts=HelperTTS(),
        allow_interruptions=True,
        min_endpointing_delay=_seconds("LIVE_VOICE_MIN_ENDPOINT", 0.3),
        max_endpointing_delay=_seconds("LIVE_VOICE_MAX_ENDPOINT", 1.1),
    )

    @session.on("user_input_transcribed")
    def _heard(ev):
        if getattr(ev, "is_final", False):
            print(heard_line(ev.transcript))

    @session.on("error")
    def _error(ev):
        print(f"session error: {getattr(ev, 'error', ev)}")

    await session.start(HelperVoice(greeting), room=ctx.room, record=False)


if __name__ == "__main__":
    if os.environ.get("LIVE_VOICE", "").strip().lower() not in {"on", "1", "true", "yes"}:
        print("LIVE_VOICE is off; not starting the voice agent")
        raise SystemExit(0)
    if not os.environ.get("LIVEKIT_API_KEY") or not os.environ.get("LIVEKIT_API_SECRET"):
        raise SystemExit("LIVEKIT_API_KEY and LIVEKIT_API_SECRET are required")
    agents.cli.run_app(server)

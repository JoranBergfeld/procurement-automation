"""Test stand-in: the real supplier SDK actor with the model replaced by a scripted chat client.

Only the model is replaced. The SDK, the reference agent, its approval flow and the gateway are the real ones.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests" / "supplier_agent"))

from fake_chat_client import ScriptedChatClient  # noqa: E402
from supplier_agent_actor import serve  # noqa: E402

serve(lambda model: ScriptedChatClient(script=model["scripted"]))

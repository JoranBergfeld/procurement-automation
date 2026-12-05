"""Deterministic stand-in for a model: replays scripted tool calls through Agent Framework.

Each script step is either a list of ``(tool_name, arguments)`` calls or a final text answer. The
client records the tool results the framework sends back so tests can check what the model saw.
"""
from collections import defaultdict
from itertools import count

from agent_framework import (BaseChatClient, ChatMiddlewareLayer, ChatResponse, Content,
                             FunctionInvocationLayer, Message)


class _ScriptedRawClient(BaseChatClient):
    def __init__(self, *, script, **kwargs):
        super().__init__(**kwargs)
        self.script = list(script)
        self.tool_results = defaultdict(list)
        self.advertised_tools = []
        self._names = {}
        self._ids = count(1)

    async def _inner_get_response(self, *, messages, stream, options, **kwargs):
        if stream:
            raise NotImplementedError("The scripted client does not stream")
        self.advertised_tools.append(sorted(tool.name for tool in options.get("tools") or []))
        for message in messages:
            for content in message.contents:
                if content.type == "function_result" and content.call_id in self._names:
                    self.tool_results[self._names.pop(content.call_id)].append(str(content.result))
        if not self.script:
            raise AssertionError("Scripted model has no further steps")
        step = self.script.pop(0)
        if isinstance(step, str):
            contents = [Content.from_text(step)]
        else:
            contents = []
            for name, arguments in step:
                call_id = f"call-{next(self._ids)}"
                self._names[call_id] = name
                contents.append(Content.from_function_call(call_id, name, arguments=arguments))
        return ChatResponse(messages=[Message(role="assistant", contents=contents)])


class ScriptedChatClient(FunctionInvocationLayer, ChatMiddlewareLayer, _ScriptedRawClient):
    pass

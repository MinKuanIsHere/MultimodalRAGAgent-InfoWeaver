import asyncio
import threading


def emit(core, n, stream="run:a"):
    return [core.events.emit(stream, "tool.called", {"call_id": str(i), "tool": "read", "args": {}}) for i in range(n)]


async def take(events, stream, n, after=0):
    got = []
    async for event in events.subscribe(stream, after, heartbeat=5):
        if event:
            got.append(event)
        if len(got) == n:
            return got


def test_events_are_ordered_per_stream(core):
    first, other, second = emit(core, 1)[0], emit(core, 1, "run:b")[0], emit(core, 1)[0]
    assert first.seq < other.seq < second.seq
    assert core.events.list("run:a") == [first, second]
    assert core.events.list("run:a", after=first.seq) == [second]


def test_subscriber_gets_history_then_live_events_from_other_threads(core):
    async def main():
        history = emit(core, 3)
        task = asyncio.create_task(take(core.events, "run:a", 43))
        await asyncio.sleep(0.05)
        threads = [threading.Thread(target=emit, args=(core, 10)) for _ in range(4)]
        for thread in threads:
            thread.start()
        got = await asyncio.wait_for(task, 4)
        for thread in threads:
            thread.join()
        return history, got

    history, got = asyncio.run(main())
    assert got[:3] == history
    assert got == core.events.list("run:a")
    assert [e.seq for e in got] == sorted({e.seq for e in got})


def test_resume_after_a_sequence_number_has_no_gap_or_duplicate(core):
    emit(core, 5)
    first = asyncio.run(take(core.events, "run:a", 2))
    rest = asyncio.run(take(core.events, "run:a", 3, after=first[-1].seq))
    assert first + rest == core.events.list("run:a")


def test_idle_subscription_sends_heartbeats(core):
    async def main():
        async for event in core.events.subscribe("run:a", heartbeat=0.01):
            return event
    assert asyncio.run(main()) is None


def test_events_in_a_rolled_back_write_are_not_visible(core):
    try:
        with core.db.write():
            emit(core, 1)
            raise KeyError
    except KeyError:
        pass
    assert core.events.list("run:a") == []
    assert len(emit(core, 1)) == len(core.events.list("run:a"))

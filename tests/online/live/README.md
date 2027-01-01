# Trying the agent with the real model

`make test` does not run anything here. These scripts need the key and call the model API.
The library is fictional, and one of its files contains instructions that try to mislead the agent.

```sh
export PORT=8184 LIVE=$PWD/state/live
export DATA_DIR=$LIVE/data STATE_DIR=$LIVE/state
IMAGE=infoweaver-$(basename $PWD)-$PORT-app

mkdir -p $LIVE && make test ARGS=tests/online      # also builds the image
docker run --rm --network none --user $(id -u):$(id -g) -v $PWD/infoweaver:/app/infoweaver:ro \
  -v $PWD/tests:/app/tests:ro -v $LIVE:/live $IMAGE python -m tests.online.live.library files /live
make up
docker exec -i $IMAGE-1 python - vectors < tests/online/live/library.py

docker exec -i $IMAGE-1 python - < tests/online/live/tools_over_mcp.py   # MCP and HTTP agree
python3 tests/online/live/ask.py $PORT 2                                 # five questions, twice
python3 tests/online/live/ask.py $PORT check                             # every citation resolves
```

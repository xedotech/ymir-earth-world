.PHONY: verify test lint build run docker

verify: lint test build

test:
	uv run pytest -v -p no:cacheprovider

lint:
	uv run ruff check src tests

build:
	cd web && npm run build

run:
	uv run uvicorn ymir.api.server:app --host 127.0.0.1 --port 8000

docker:
	docker compose up --build

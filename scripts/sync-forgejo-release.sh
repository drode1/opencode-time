#!/usr/bin/env bash
set -euo pipefail

if [[ "${GITHUB_SERVER_URL:-https://github.com}" != "https://github.com" ]]; then
	echo "Release mirroring is only enabled on GitHub" >&2
	exit 0
fi

: "${FORGEJO_TOKEN:?FORGEJO_TOKEN is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"

tag=${1:-${TAG:-}}
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
	echo "Expected a vX.Y.Z tag" >&2
	exit 1
}

forgejo_url=${FORGEJO_URL:-https://git.eremezov.ru}
forgejo_url=${forgejo_url%/}
forgejo_repo=${FORGEJO_REPO:-e.remezov/opencode-time}
github_repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}
api="$forgejo_url/api/v1"

header_file=$(mktemp)
body_file=$(mktemp)
download_dir=$(mktemp -d)
cleanup() {
	rm -f -- "$header_file" "$body_file"
	rm -rf -- "$download_dir"
}
trap cleanup EXIT
chmod 600 "$header_file"
printf 'Authorization: token %s\n' "$FORGEJO_TOKEN" >"$header_file"

api_call() {
	curl --fail --silent --show-error --retry 3 --retry-delay 2 -H @"$header_file" "$@"
}

echo "Requesting Forgejo mirror sync for $tag"
api_call -X POST "$api/repos/$forgejo_repo/mirror-sync" >/dev/null

for attempt in {1..60}; do
	if api_call "$api/repos/$forgejo_repo/tags/$tag" >/dev/null 2>&1; then
		break
	fi
	if [[ "$attempt" == 60 ]]; then
		echo "Forgejo did not expose tag $tag after mirror sync" >&2
		exit 1
	fi
	sleep 5
done

gh release view "$tag" --repo "$github_repo" --json body --jq .body >"$body_file"

release_json=""
if release_json=$(api_call "$api/repos/$forgejo_repo/releases/tags/$tag" 2>/dev/null); then
	release_id=$(jq -r .id <<<"$release_json")
	existing_name=$(jq -r .name <<<"$release_json")
	if [[ "$existing_name" == "$tag" ]]; then
		jq -n --rawfile body "$body_file" '{body: $body}' |
			api_call -X PATCH -H 'Content-Type: application/json' --data-binary @- \
				"$api/repos/$forgejo_repo/releases/$release_id" >/dev/null
	fi
else
	release_id=$(jq -n --arg tag "$tag" --rawfile body "$body_file" \
		'{tag_name: $tag, name: $tag, body: $body}' |
		api_call -X POST -H 'Content-Type: application/json' --data-binary @- \
			"$api/repos/$forgejo_repo/releases" | jq -r .id)
fi

gh release download "$tag" --repo "$github_repo" --dir "$download_dir"
existing=$(api_call "$api/repos/$forgejo_repo/releases/$release_id/assets" | jq -r '.[].name')
while IFS= read -r asset; do
	[[ -n "$asset" ]] || continue
	name=${asset##*/}
	if grep -Fqx -- "$name" <<<"$existing"; then
		echo "Asset already present: $name"
		continue
	fi
	encoded_name=$(jq -rn --arg name "$name" '$name|@uri')
	echo "Uploading asset: $name"
	api_call -X POST -F "attachment=@$asset" \
		"$api/repos/$forgejo_repo/releases/$release_id/assets?name=$encoded_name" >/dev/null
done < <(find "$download_dir" -type f -print)

echo "Mirrored $tag to $forgejo_repo"

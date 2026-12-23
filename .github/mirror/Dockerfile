# Images CI, the release and the Dockerfile pull from ghcr.io/lets-parley/mirror.
# Never built: scripts/mirror-images.sh copies each FROM line by digest. It is a
# Dockerfile only so Dependabot keeps the tags and digests current.
FROM public.ecr.aws/docker/library/postgres:16-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685
FROM public.ecr.aws/docker/library/node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb
FROM public.ecr.aws/docker/library/golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d
FROM public.ecr.aws/vend/tonistiigi/binfmt:latest@sha256:400a4873b838d1b89194d982c45e5fb3cda4593fbfd7e08a02e76b03b21166f0
FROM public.ecr.aws/vend/moby/buildkit:buildx-stable-1@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c

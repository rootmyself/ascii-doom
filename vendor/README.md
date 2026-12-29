# vendor

## doomgeneric

- 출처: https://github.com/ozkl/doomgeneric
- 커밋: `e257a09527062bfb986b6e5e0780839b6cbd5b71`
- 라이선스: GPL-2.0 (`doomgeneric/LICENSE`)
- 반입 범위: 업스트림 `doomgeneric/` 디렉터리의 `.c`/`.h` 파일 전체와 `LICENSE`.
  바이너리, `Makefile.*`, IDE 프로젝트 파일은 복사하지 않았다.
- `vendor/doomgeneric/` 아래 파일은 위 커밋의 업스트림 원본에 웹 이식용 최소 수정을 더한 것이다.
  게임 로직(AI·무기·맵)은 고치지 않는다.
- 로컬 수정은 가능하면 `engine/` 같은 별도 위치에 둔다. 원본을 고쳐야 하면
  별도 커밋에서 수정하고 해당 변경을 `ascii-doom:` 주석으로 표시한다.

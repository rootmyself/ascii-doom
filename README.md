# ASCII DOOM

원본 Doom C 엔진(doomgeneric)을 WebAssembly로 빌드하고, 320×200 팔레트 화면을 터미널 글자처럼 보이는 ASCII 화면으로 그려 브라우저에서 플레이하는 프로젝트입니다.

배포 페이지: <https://rootmyself.github.io/ascii-doom/>

배포 페이지에는 자유 게임 데이터인 **Freedoom** (`freedoom1.wad`)이 기본 WAD로 포함되어 있습니다. 별도 설치 없이 바로 플레이할 수 있습니다.

## 기능

- doomgeneric의 게임 로직과 렌더링 결과를 ASCII 문자로 변환해 Canvas에 표시
- 색상 4가지: 원본 Doom 색을 쓰는 원색(기본), 녹색, 호박색, 흰색
- 격자 7단계: 80×25, 120×40, 160×50, 240×75(기본), 320×100, 320×150, 320×200
- 적·아이템 강조, 벽 윤곽선, 색깔 문·열쇠의 R/B/Y 글자 표시
- 원래 배치의 상태 표시줄·메뉴·메시지도 같은 ASCII 화면에 표시
- 키보드와 마우스(포인터 잠금으로 시점 회전·발사), 전체 화면
- WAD 파일 선택(`\`)으로 다른 Doom IWAD 사용 가능
- 격자와 색상 설정을 브라우저 `localStorage`에 저장

아직 구현되지 않은 것: **소리(효과음·배경음악)는 없습니다.** 모바일 터치 조작도 지원하지 않습니다.

## 알려진 문제

- 320열의 고밀도 격자(320×150·320×200)에서는 원색·단색 테마 모두 그리기 비용이 커져 35Hz 프레임 예산(약 28.6ms)을 넘길 수 있습니다(1440×900 DPR2 기준 320×200에서 원색 p95 약 54ms, 단색 p95 약 34ms). 이때 프레임이 떨어지며, `[` 키로 격자를 낮추면 됩니다.

## 조작

| 동작 | 입력 |
|---|---|
| 이동 | `W` `A` `S` `D` 또는 방향키 |
| 시점 회전 | 게임 화면 클릭으로 마우스 잠금 후 마우스 좌우 이동 |
| 발사 | 마우스 왼쪽 클릭 / `J` / `Ctrl` |
| 사용(문·스위치) | `Space` |
| 메뉴 | `Esc` / `Enter` |
| WAD 선택 | `\` |
| 격자 크기 | `[` `]` |
| 색상 전환 | `` ` `` |
| 전체 화면 | `PageUp` (다시 누르면 해제) |

`Ctrl+W`는 브라우저 탭을 닫을 수 있으니 주의하세요. 전체 화면에서는 브라우저의 `W` 키 예약을 시도하지만, 브라우저·운영체제에 따라 막지 못할 수 있습니다.

## 로컬 실행

준비물:

- Node.js 22 이상과 npm
- Emscripten 7.0.5 (`emcc`가 `PATH`에 있어야 함)

Emscripten 설치 예시:

```sh
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install 7.0.5
./emsdk activate 7.0.5
source ./emsdk_env.sh
```

저장소 루트에서:

```sh
npm ci
npm run fetch-wad
npm run build:engine
npm run dev
```

- `npm run fetch-wad`: 셰어웨어 DOOM1.WAD 1.9를 `wad/doom1.wad`로 내려받고 크기·MD5·SHA-256을 검증합니다. WAD는 저장소에 커밋하지 않습니다.
- `npm run build:engine`: doomgeneric WASM 엔진을 빌드해 `build/engine/doom.mjs`, `build/engine/doom.wasm`을 만듭니다. 빌드 결과도 커밋하지 않습니다.
- `npm run dev`: Vite 개발 서버를 띄웁니다. 로컬 개발에서는 기존처럼 `wad/doom1.wad`가 기본 WAD이고, 화면의 WAD 선택(`\`)으로 다른 WAD를 열 수 있습니다.

검증 명령:

```sh
npm test
npm run typecheck
npm run build
```

`npm test`는 빌드된 엔진(`build/engine/`)과 내려받은 WAD(`wad/doom1.wad`)가 있어야 실행됩니다.

## 배포

GitHub Pages 배포는 `.github/workflows/pages.yml`이 담당합니다. `main` 브랜치에 push하거나 `workflow_dispatch`로 수동 실행하면 동작합니다.

워크플로 순서:

1. Emscripten 7.0.5를 `emscripten-core/setup-emsdk`로 설치하고 `npm ci`, `npm run build:engine` 실행
2. 공식 Freedoom 0.13.0 릴리스 zip을 내려받아 SHA-256(`3f9b264f3e3ce503b4fb7f6bdcb1f419d93c7b546f4df3e874dd878db9688f59`) 검증
3. `VITE_DEFAULT_WAD=freedoom1.wad`와 `--base=/ascii-doom/`로 Vite 프로덕션 빌드
4. `freedoom1.wad`와 Freedoom 라이선스 파일 `COPYING.txt`를 `dist/wad/`에 넣어 배포 산출물에 포함
5. `actions/upload-pages-artifact`와 `actions/deploy-pages`로 GitHub Pages에 배포

저장소 Settings → Pages에서 배포 소스를 **GitHub Actions**로 설정해야 합니다. 배포 산출물에는 셰어웨어 WAD를 포함하지 않습니다.

## WAD 파일

- 배포 페이지: `/ascii-doom/wad/freedoom1.wad` (Freedoom Phase 1)를 기본으로 불러옵니다.
- 로컬 개발: `wad/doom1.wad`(셰어웨어 DOOM1.WAD)를 기본으로 불러옵니다.
- WAD 선택 버튼이나 `\` 키로 파일을 고르면 엔진 메모리 파일시스템에 올려 실행합니다. 알려진 Doom 계열 파일 이름은 그 이름으로, 그 밖의 이름은 `/game.wad`로 전달해 엔진이 내용으로 판별합니다.
- Freedoom 0.13.0 E1M1~E1M9는 vanilla Doom 한계를 지키도록 만들어져 doomgeneric 빌드에서도 동작하는 것을 확인했습니다.

## 크레딧과 라이선스

- **doomgeneric**: <https://github.com/ozkl/doomgeneric> (커밋 `e257a09527062bfb986b6e5e0780839b6cbd5b71`), GPL-2.0. 원본 소스는 `vendor/doomgeneric/`에 있으며, 웹 플랫폼 연결·표시 버퍼·화면 와이프 등을 위한 수정 부분은 소스에 `ascii-doom:` 주석으로 표시되어 있습니다. 전체 라이선스 전문은 `vendor/doomgeneric/LICENSE`와 루트의 `LICENSE`에 있습니다.
- **Freedoom**: <https://freedoom.github.io/>, Freedoom 0.13.0, BSD-3-Clause (Copyright © 2001-2024 Contributors to the Freedoom project). 배포 산출물에는 `freedoom1.wad`와 라이선스 원문 `COPYING.txt`가 함께 포함됩니다.
- **셰어웨어 DOOM1.WAD**: 저장소와 배포 산출물에 포함하지 않습니다. `npm run fetch-wad`는 로컬 개발용으로만 Debian 비자유 미러에서 내려받으며, WAD 자체의 배포 조건이 적용됩니다. 재배포하지 마세요.
- 이 저장소의 자체 코드는 GPL-2.0(`LICENSE`)으로 배포됩니다.

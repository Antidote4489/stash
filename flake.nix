{
  description = "stash dev environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { nixpkgs, ... }:
    let
      forAllSystems = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ];
    in {
      devShells = forAllSystems (system:
        let pkgs = nixpkgs.legacyPackages.${system};
        in {
          default = pkgs.mkShell {
            packages = with pkgs; [
              go
              golangci-lint
              gnumake
              nodejs
              pnpm_10 # major pinned by packageManager in ui/v2.5/package.json
              ffmpeg
            ];
          };
        });
    };
}

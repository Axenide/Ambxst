# Ambxst for AXTML
Basically a reimplementation of Ambxst in my new web-based framework.

## Icons

The toolbar uses SVGs from [Phosphor Icons](https://github.com/phosphor-icons/core) in `vendor/phosphor`.
Initialize the submodule after cloning:

```sh
git submodule update --init --recursive
```

To update the icons from upstream, run `git submodule update --remote vendor/phosphor` and commit the updated submodule pointer in this repository. Until then, checkouts use the pinned revision.

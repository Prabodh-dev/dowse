// The documentation releases the evaluation corpus is made of. See fetch-corpus.mjs.
export const SOURCES = [
  {
    name: 'django',
    title: 'Django documentation',
    version: '6.1.4',
    url: 'https://files.pythonhosted.org/packages/24/ee/343918ea09635e6971a2ade48e3d5faf44a2fc26d5b2afc83aa818b66ecd/django-6.1.4.tar.gz',
    sha256: '15426d60693e8d1cdeb73cbbb776a2222a6953cf9e16de32e303bd9581e3cbef',
    license: 'BSD-3-Clause',
    licenseFile: 'LICENSE',
    folder: 'django-6.1.4',
    extension: '.txt',
    skip: ['releases/', '_theme/'],
  },
  {
    name: 'flask',
    title: 'Flask documentation',
    version: '3.1.3',
    url: 'https://files.pythonhosted.org/packages/26/00/35d85dcce6c57fdc871f3867d465d780f302a175ea360f62533f12b27e2b/flask-3.1.3.tar.gz',
    sha256: '0ef0e52b8a9cd932855379197dd8f94047b359ca0a78695144304cb45f87c9eb',
    license: 'BSD-3-Clause',
    licenseFile: 'LICENSE.txt',
    folder: 'flask-3.1.3',
    extension: '.rst',
    skip: ['changes.rst', 'license.rst', 'contributing.rst', '_static/'],
  },
];
